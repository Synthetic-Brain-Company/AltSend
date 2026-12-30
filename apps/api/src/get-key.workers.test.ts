import { env } from "cloudflare:workers";
import { createApiKey, hashKeySecret, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/keys/{id} in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-072). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The activity log read must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(path: string, secret?: string, method = "GET") {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const get = (path: string, secret?: string) => request(path, secret);

describe("GET /v1/keys/{id} in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let readerA = { id: "", secret: "" };
  let sendOnlyA = { id: "", secret: "" };
  let revokedA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };

  const makeKey = async (accountId: string, scopes: string[], name = "Example key") => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name,
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Key Door A" }, { name: "Example Key Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["keys:read"], "Reader A");
    sendOnlyA = await makeKey(a, ["emails:send", "emails:read"], "Send only A");
    revokedA = await makeKey(a, ["emails:read"], "Revoked A");
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: revokedA.id });
    readerB = await makeKey(b, ["keys:read"], "Reader B");
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives one key with its name, last 4 characters, scopes and times", async () => {
    const answer = await get(`/v1/keys/${sendOnlyA.id}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = json(answer.text);
    expect(body).toMatchObject({
      id: sendOnlyA.id,
      name: "Send only A",
      last4: sendOnlyA.secret.slice(-4),
      scopes: ["emails:send", "emails:read"],
      revokedAt: null,
    });
    expect(Object.keys(body).sort()).toEqual([
      "approvalMode",
      "createdAt",
      "dailyWriteLimit",
      "expiresAt",
      "id",
      "last4",
      "name",
      "pausedAt",
      "revokedAt",
      "scopes",
    ]);
  });

  it("never shows a secret or a hash, not even for the key that is asking", async () => {
    for (const key of [readerA, sendOnlyA, revokedA]) {
      const answer = await get(`/v1/keys/${key.id}`, readerA.secret);
      expect(answer.text).not.toContain(key.secret);
      expect(answer.text).not.toContain(key.secret.slice(3));
      expect(answer.text).not.toContain(await hashKeySecret(key.secret));
      expect(answer.text).not.toMatch(/hash/i);
    }
  });

  it("gives a revoked key with the time it was revoked", async () => {
    const answer = await get(`/v1/keys/${revokedA.id}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect((json(answer.text) as { revokedAt: string | null }).revokedAt).toEqual(
      expect.any(String),
    );
  });

  it("gives the same key as the list does", async () => {
    const list = json((await get("/v1/keys?limit=100", readerA.secret)).text) as {
      data: { id: string }[];
    };
    const fromList = list.data.find((row) => row.id === sendOnlyA.id);
    const one = json((await get(`/v1/keys/${sendOnlyA.id}`, readerA.secret)).text);
    expect(one).toEqual(fromList);
  });

  it("answers the same 404 for a key of another account as for one that does not exist", async () => {
    const foreign = await get(`/v1/keys/${readerB.id}`, readerA.secret);
    const missing = await get(`/v1/keys/key_${"A".repeat(24)}`, readerA.secret);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect(foreign.text).toContain("key_not_found");
    expect(foreign.text).not.toContain("Reader B");
  });

  it("answers 404 for an ID that cannot be one of ours", async () => {
    for (const id of ["nonsense", "sup_abcdefghijklmnopqrstuvwx", "Reader%20A"]) {
      const answer = await get(`/v1/keys/${id}`, readerA.secret);
      expect(answer.status).toBe(404);
      expect(answer.text).toContain("key_not_found");
    }
  });

  it("answers 403 missing_scope to a key that may not read keys", async () => {
    const answer = await get(`/v1/keys/${readerA.id}`, sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    const path = `/v1/keys/${readerA.id}`;
    expect((await get(path)).status).toBe(401);
    expect((await get(path, `sk_${"Z".repeat(43)}`)).status).toBe(401);
    expect((await get(path, revokedA.secret)).status).toBe(401);
  });

  it("gives the no-such-route answer for another method", async () => {
    const answer = await request(`/v1/keys/${readerA.id}`, readerA.secret, "PUT");
    expect(answer.status).toBe(404);
    expect(answer.text).toContain("not_found");
  });
});
