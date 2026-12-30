import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq, inArray } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The key settings of D-118 in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(method: string, path: string, secret: string, body?: unknown) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

const HOUR = 3_600_000;

describe("key settings in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  const makeKey = async (accountId: string, scopes: string[], expiresAt?: Date) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };
  const setupAccount = async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Key Settings Door ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return {
      accountId: account.id,
      manager: await makeKey(account.id, ["keys:write", "keys:read", "emails:read"]),
      reader: await makeKey(account.id, ["keys:read"]),
      target: await makeKey(account.id, ["emails:read"]),
    };
  };
  type Setup = Awaited<ReturnType<typeof setupAccount>>;
  let mine: Setup;
  let theirs: Setup;

  beforeAll(async () => {
    mine = await setupAccount();
    theirs = await setupAccount();
  });

  afterAll(async () => {
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("renames a key and sets a stop time, and the key reads show both", async () => {
    const s = await setupAccount();
    const stop = new Date(Date.now() + 5 * HOUR).toISOString();
    const patched = await call("PATCH", `/v1/keys/${s.target.id}`, s.manager.secret, {
      name: "Support agent",
      expiresAt: stop,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      id: s.target.id,
      name: "Support agent",
      expiresAt: stop,
      changed: true,
    });
    const read = await call("GET", `/v1/keys/${s.target.id}`, s.manager.secret);
    expect(read.body).toMatchObject({ name: "Support agent", expiresAt: stop });
    const list = await call("GET", "/v1/keys", s.manager.secret);
    const entry = (list.body as { data: { id: string; expiresAt: string | null }[] }).data.find(
      (key) => key.id === s.target.id,
    );
    expect(entry?.expiresAt).toBe(stop);
    // The key still works before its time.
    expect((await call("GET", "/v1/emails", s.target.secret)).status).toBe(200);
  });

  it("answers the same again, with changed false, and moves a stop time closer but never later", async () => {
    const s = await setupAccount();
    const stop = new Date(Date.now() + 5 * HOUR).toISOString();
    await call("PATCH", `/v1/keys/${s.target.id}`, s.manager.secret, { expiresAt: stop });
    const again = await call("PATCH", `/v1/keys/${s.target.id}`, s.manager.secret, {
      expiresAt: stop,
    });
    expect(again.body).toMatchObject({ changed: false });
    const sooner = new Date(Date.now() + 2 * HOUR).toISOString();
    const closer = await call("PATCH", `/v1/keys/${s.target.id}`, s.manager.secret, {
      expiresAt: sooner,
    });
    expect(closer.body).toMatchObject({ expiresAt: sooner, changed: true });
    const later = await call("PATCH", `/v1/keys/${s.target.id}`, s.manager.secret, {
      expiresAt: stop,
    });
    expect(later.status).toBe(400);
    expect(later.body).toMatchObject({ error: { code: "invalid_key_expiry", field: "expiresAt" } });
  });

  it("makes a key that stops at a time, and answers key_expired after that time", async () => {
    const s = await setupAccount();
    const stop = new Date(Date.now() + 3 * HOUR).toISOString();
    const made = await call("POST", "/v1/keys", s.manager.secret, {
      name: "Contractor",
      scopes: ["emails:read"],
      expiresAt: stop,
    });
    expect(made.status).toBe(201);
    const key = made.body as { id: string; secret: string; expiresAt: string };
    expect(key.expiresAt).toBe(stop);
    expect((await call("GET", "/v1/emails", key.secret)).status).toBe(200);
    await db
      .update(apiKeys)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiKeys.id, key.id));
    const late = await call("GET", "/v1/emails", key.secret);
    expect(late.status).toBe(401);
    expect(late.body).toMatchObject({ error: { code: "key_expired" } });
  });

  it("makes a key with a time in the past: 400 invalid_key_expiry, and no key", async () => {
    const s = await setupAccount();
    const before = await db.select().from(apiKeys).where(eq(apiKeys.accountId, s.accountId));
    const made = await call("POST", "/v1/keys", s.manager.secret, {
      name: "Late",
      scopes: ["emails:read"],
      expiresAt: new Date(Date.now() - HOUR).toISOString().replace(/\.\d+Z$/, "Z"),
    });
    expect(made.status).toBe(400);
    expect(made.body).toMatchObject({ error: { code: "invalid_key_expiry", field: "expiresAt" } });
    const after = await db.select().from(apiKeys).where(eq(apiKeys.accountId, s.accountId));
    expect(after.length).toBe(before.length);
  });

  it("lets a key that stops make only keys that stop no later than itself", async () => {
    const s = await setupAccount();
    const own = new Date(Date.now() + 3 * HOUR);
    const timed = await makeKey(s.accountId, ["keys:write", "emails:read"], own);
    const none = await call("POST", "/v1/keys", timed.secret, {
      name: "No time",
      scopes: ["emails:read"],
    });
    expect(none.status).toBe(400);
    expect(none.body).toMatchObject({ error: { code: "invalid_key_expiry" } });
    const later = await call("POST", "/v1/keys", timed.secret, {
      name: "Later",
      scopes: ["emails:read"],
      expiresAt: new Date(own.getTime() + HOUR).toISOString(),
    });
    expect(later.status).toBe(400);
    const sooner = await call("POST", "/v1/keys", timed.secret, {
      name: "Sooner",
      scopes: ["emails:read"],
      expiresAt: new Date(own.getTime() - HOUR).toISOString(),
    });
    expect(sooner.status).toBe(201);
  });

  it("gives 404 for a key of another account, and changes nothing there", async () => {
    const result = await call("PATCH", `/v1/keys/${theirs.target.id}`, mine.manager.secret, {
      name: "Taken",
    });
    expect(result.status).toBe(404);
    expect(result.body).toMatchObject({ error: { code: "key_not_found" } });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, theirs.target.id));
    expect(row?.name).toBe("Example key");
  });

  it("gives 403 without keys:write, and 409 for a revoked key", async () => {
    const denied = await call("PATCH", `/v1/keys/${mine.target.id}`, mine.reader.secret, {
      name: "Nope",
    });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ error: { code: "missing_scope" } });
    const s = await setupAccount();
    await call("DELETE", `/v1/keys/${s.target.id}`, s.manager.secret);
    const revoked = await call("PATCH", `/v1/keys/${s.target.id}`, s.manager.secret, {
      name: "After",
    });
    expect(revoked.status).toBe(409);
    expect(revoked.body).toMatchObject({ error: { code: "key_not_active" } });
  });

  it("writes the log entries, by key ID, with no secret", async () => {
    const s = await setupAccount();
    await call("PATCH", `/v1/keys/${s.target.id}`, s.manager.secret, {
      name: "Logged",
      expiresAt: new Date(Date.now() + 2 * HOUR).toISOString(),
    });
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, s.accountId));
    const mineEntries = entries.filter((entry) =>
      ["api_key.renamed", "api_key.expiry_set"].includes(entry.action),
    );
    expect(mineEntries.map((entry) => entry.action).sort()).toEqual([
      "api_key.expiry_set",
      "api_key.renamed",
    ]);
    for (const entry of mineEntries) {
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.manager.id,
        targetId: s.target.id,
      });
    }
    expect(JSON.stringify(entries)).not.toContain(s.target.secret);
    expect(JSON.stringify(entries)).not.toContain(s.manager.secret);
  });
});
