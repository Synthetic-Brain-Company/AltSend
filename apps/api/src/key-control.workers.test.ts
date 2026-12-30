import { env } from "cloudflare:workers";
import { createApiKey, resumeKeyAs } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The key control routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-100). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The key routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  init: { method?: string; body?: unknown } = {},
) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${secret}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

describe("the key control routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let managerA = { id: "", secret: "" };
  let managerB = { id: "", secret: "" };
  const run = Math.random().toString(36).slice(2, 10);

  const makeKey = async (
    accountId: string,
    scopes: string[],
    extra: Record<string, unknown> = {},
  ) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
      ...extra,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };
  // A key that a manager made through the API.
  const makeThroughApi = async (body: Record<string, unknown>) => {
    const answer = await request("/v1/keys", managerA.secret, { method: "POST", body });
    expect(answer.status).toBe(201);
    const made = json(answer.text);
    return { id: String(made.id), secret: String(made.secret), body: made };
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Key Door A" }, { name: "Example Key Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    managerA = await makeKey(a, [
      "keys:write",
      "keys:read",
      "emails:read",
      "contacts:write",
      "domains:write",
    ]);
    managerB = await makeKey(b, ["keys:write", "keys:read"]);
  });

  afterAll(async () => {
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("makes a key, shows its secret once, and the new key works", async () => {
    const answer = await request("/v1/keys", managerA.secret, {
      method: "POST",
      body: { name: "Agent one", scopes: ["emails:read"] },
    });
    expect(answer.status).toBe(201);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const made = json(answer.text);
    expect(made).toMatchObject({
      name: "Agent one",
      scopes: ["emails:read"],
      approvalMode: "pending_approval",
      dailyWriteLimit: null,
    });
    expect(String(made.secret)).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
    expect(String(made.id)).toMatch(/^key_[0-9A-Za-z]{24}$/);
    expect(made.last4).toBe(String(made.secret).slice(-4));
    expect(Object.keys(made).sort()).toEqual([
      "approvalMode",
      "dailyWriteLimit",
      "expiresAt",
      "id",
      "last4",
      "name",
      "scopes",
      "secret",
    ]);

    // The new key can read, and the secret is in no other answer.
    expect((await request("/v1/emails", String(made.secret))).status).toBe(200);
    const shown = await request(`/v1/keys/${made.id}`, managerA.secret);
    expect(shown.status).toBe(200);
    expect(shown.text).not.toContain(String(made.secret));
    expect(json(shown.text)).toMatchObject({
      id: made.id,
      approvalMode: "pending_approval",
      dailyWriteLimit: null,
      pausedAt: null,
      revokedAt: null,
    });
    const listed = await request("/v1/keys", managerA.secret);
    expect(listed.text).not.toContain(String(made.secret));
  });

  it("refuses a key that is stronger than the key that makes it", async () => {
    const reader = await makeThroughApi({ name: "Reader", scopes: ["emails:read"] });
    for (const scopes of [
      ["keys:write"],
      ["emails:read", "keys:write"],
      ["emails:send"],
      ["nonsense"],
      [],
    ]) {
      const answer = await request("/v1/keys", managerA.secret, {
        method: "POST",
        body: { name: "Bad", scopes },
      });
      expect(answer.status).toBe(400);
      expect(json(answer.text)).toMatchObject({
        error: { code: "invalid_scopes", field: "scopes" },
      });
    }
    // A key without keys:write cannot make a key at all.
    const answer = await request("/v1/keys", reader.secret, {
      method: "POST",
      body: { name: "Bad", scopes: ["emails:read"] },
    });
    expect(answer.status).toBe(403);
    expect(json(answer.text)).toMatchObject({ error: { code: "missing_scope" } });
    const all = await db.select().from(apiKeys).where(eq(apiKeys.accountId, a));
    expect(all.some((row) => row.name === "Bad")).toBe(false);
  });

  it("pauses a key at once, refuses it on reads and writes, and only a person resumes it", async () => {
    const agent = await makeThroughApi({
      name: "Agent pause",
      scopes: ["emails:read", "contacts:write"],
    });
    expect((await request("/v1/emails", agent.secret)).status).toBe(200);

    const paused = await request(`/v1/keys/${agent.id}/pause`, managerA.secret, { method: "POST" });
    expect(paused.status).toBe(200);
    expect(json(paused.text)).toMatchObject({
      id: agent.id,
      changed: true,
      pausedAt: expect.any(String),
    });
    const again = await request(`/v1/keys/${agent.id}/pause`, managerA.secret, { method: "POST" });
    expect(json(again.text)).toMatchObject({ changed: false });

    for (const [path, method, body] of [
      ["/v1/emails", "GET", undefined],
      ["/v1/contacts", "POST", { email: `paused-${run}@example.org` }],
    ] as const) {
      const answer = await request(path, agent.secret, { method, ...(body ? { body } : {}) });
      expect(answer.status).toBe(403);
      expect(json(answer.text)).toMatchObject({ error: { code: "key_paused" } });
    }
    expect(await db.select().from(contacts).where(eq(contacts.accountId, a))).toEqual([]);
    // The manager is not paused and still works.
    expect((await request("/v1/emails", managerA.secret)).status).toBe(200);
    expect(json((await request(`/v1/keys/${agent.id}`, managerA.secret)).text)).toMatchObject({
      pausedAt: expect.any(String),
    });

    // No route resumes a key, not even for the manager.
    const resume = await request(`/v1/keys/${agent.id}/resume`, managerA.secret, {
      method: "POST",
    });
    expect(resume.status).toBe(404);
    expect((await request("/v1/emails", agent.secret)).status).toBe(403);

    // A person resumes it, and it works again.
    const resumed = await resumeKeyAs(
      db,
      { kind: "person", accountId: a, userId: "usr_exampleuser", role: "owner" },
      { keyId: agent.id },
    );
    expect(resumed).toMatchObject({ ok: true, changed: true });
    expect((await request("/v1/emails", agent.secret)).status).toBe(200);
  });

  it("revokes a key for good, and says so when asked twice", async () => {
    const agent = await makeThroughApi({ name: "Agent revoke", scopes: ["emails:read"] });
    const revoked = await request(`/v1/keys/${agent.id}`, managerA.secret, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    expect(json(revoked.text)).toMatchObject({
      id: agent.id,
      changed: true,
      revokedAt: expect.any(String),
    });
    const again = await request(`/v1/keys/${agent.id}`, managerA.secret, { method: "DELETE" });
    expect(json(again.text)).toMatchObject({ changed: false });
    const refused = await request("/v1/emails", agent.secret);
    expect(refused.status).toBe(401);
    expect(json(refused.text)).toMatchObject({ error: { code: "invalid_key" } });
  });

  it("stops the changes of a key at its daily limit, and never stops a read", async () => {
    const agent = await makeThroughApi({
      name: "Agent limit",
      scopes: ["contacts:write", "emails:read"],
      dailyWriteLimit: 2,
    });
    expect(agent.body.dailyWriteLimit).toBe(2);
    const add = (n: number) =>
      request("/v1/contacts", agent.secret, {
        method: "POST",
        body: { email: `lim${n}-${run}@example.org` },
      });
    expect((await add(1)).status).toBe(201);
    expect((await add(2)).status).toBe(201);
    const third = await add(3);
    expect(third.status).toBe(429);
    expect(json(third.text)).toMatchObject({ error: { code: "key_limit_reached" } });
    expect((await request("/v1/emails", agent.secret)).status).toBe(200);
    const mine = await db.select().from(contacts).where(eq(contacts.accountId, a));
    expect(mine.filter((row) => row.email.startsWith("lim"))).toHaveLength(2);
  });

  it("does not ask a person when the key is blocked, and asks when it is not", async () => {
    const name = `mode-${run}.example.com`;
    const [domain] = await db
      .insert(domains)
      .values({ accountId: a, name, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const blocked = await makeThroughApi({
      name: "Agent blocked",
      scopes: ["domains:write"],
      approvalMode: "blocked",
    });
    const refused = await request(`/v1/domains/${domain.id}`, blocked.secret, { method: "DELETE" });
    expect(refused.status).toBe(409);
    expect(json(refused.text)).toMatchObject({ error: { code: "approval_required" } });
    expect(
      await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, a)),
    ).toEqual([]);

    const asker = await makeThroughApi({ name: "Agent asks", scopes: ["domains:write"] });
    const asked = await request(`/v1/domains/${domain.id}`, asker.secret, { method: "DELETE" });
    expect(asked.status).toBe(202);
    expect(
      await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, a)),
    ).toHaveLength(1);
  });

  it("answers 404 for another account's key, and changes nothing", async () => {
    const theirs = await makeKey(b, ["emails:read"]);
    for (const [path, method] of [
      [`/v1/keys/${theirs.id}`, "DELETE"],
      [`/v1/keys/${theirs.id}/pause`, "POST"],
    ] as const) {
      const answer = await request(path, managerA.secret, { method });
      expect(answer.status).toBe(404);
      expect(json(answer.text)).toMatchObject({ error: { code: "key_not_found", field: "id" } });
    }
    expect((await request("/v1/emails", theirs.secret)).status).toBe(200);
    expect(json((await request(`/v1/keys/${theirs.id}`, managerB.secret)).text)).toMatchObject({
      pausedAt: null,
      revokedAt: null,
    });
  });

  it("answers 403 missing_scope for a key that may only read keys", async () => {
    const reader = await makeKey(a, ["keys:read"]);
    for (const [path, method, body] of [
      ["/v1/keys", "POST", { name: "X", scopes: ["keys:read"] }],
      [`/v1/keys/${managerA.id}`, "DELETE", undefined],
      [`/v1/keys/${managerA.id}/pause`, "POST", undefined],
    ] as const) {
      const answer = await request(path, reader.secret, { method, ...(body ? { body } : {}) });
      expect(answer.status).toBe(403);
      expect(json(answer.text)).toMatchObject({ error: { code: "missing_scope" } });
    }
    expect((await request("/v1/emails", managerA.secret)).status).toBe(200);
  });

  it("answers 405 for a method that /v1/keys does not take", async () => {
    const answer = await request("/v1/keys", managerA.secret, { method: "PUT" });
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET, POST");
  });
});
