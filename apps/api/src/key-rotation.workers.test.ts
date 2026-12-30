import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq, inArray } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The rotate route and the key expiry of D-117 in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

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

describe("rotating a key in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  const makeKey = async (accountId: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };
  const setupAccount = async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Rotation Door ${run} ${++counter}` })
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

  it("swaps a key: 201 with a new secret, the new key works and the old key is refused", async () => {
    const swap = await setupAccount();
    const rotated = await call(
      "POST",
      `/v1/keys/${swap.target.id}/rotate`,
      swap.manager.secret,
      {},
    );
    expect(rotated.status).toBe(201);
    const body = rotated.body as {
      key: { id: string; secret: string; scopes: string[]; name: string };
      replaced: { id: string; status: string; expiresAt: string | null };
    };
    expect(body.key.scopes).toEqual(["emails:read"]);
    expect(body.key.name).toBe("Example key");
    expect(body.replaced).toEqual({ id: swap.target.id, status: "revoked", expiresAt: null });
    expect((await call("GET", "/v1/emails", body.key.secret)).status).toBe(200);
    const old = await call("GET", "/v1/emails", swap.target.secret);
    expect(old.status).toBe(401);
    expect(old.body).toMatchObject({ error: { code: "invalid_key" } });
  });

  it("lets the old key work until the time it was given, and then answers key_expired", async () => {
    const swap = await setupAccount();
    const until = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const rotated = await call("POST", `/v1/keys/${swap.target.id}/rotate`, swap.manager.secret, {
      oldKeyExpiresAt: until,
    });
    expect(rotated.status).toBe(201);
    expect(rotated.body).toMatchObject({ replaced: { status: "expiring", expiresAt: until } });
    expect((await call("GET", "/v1/emails", swap.target.secret)).status).toBe(200);
    await db
      .update(apiKeys)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiKeys.id, swap.target.id));
    const late = await call("GET", "/v1/emails", swap.target.secret);
    expect(late.status).toBe(401);
    expect(late.body).toMatchObject({ error: { code: "key_expired" } });
  });

  it("refuses a time in the past with 400, and a key of another account with 404", async () => {
    const past = await call("POST", `/v1/keys/${mine.target.id}/rotate`, mine.manager.secret, {
      oldKeyExpiresAt: "2020-01-01T00:00:00Z",
    });
    expect(past.status).toBe(400);
    expect(past.body).toMatchObject({
      error: { code: "invalid_key_expiry", field: "oldKeyExpiresAt" },
    });
    const foreign = await call(
      "POST",
      `/v1/keys/${theirs.target.id}/rotate`,
      mine.manager.secret,
      {},
    );
    const unknown = await call(
      "POST",
      `/v1/keys/key_${"z".repeat(24)}/rotate`,
      mine.manager.secret,
      {},
    );
    expect(foreign.status).toBe(404);
    expect(unknown).toEqual(foreign);
    expect((await call("GET", "/v1/emails", theirs.target.secret)).status).toBe(200);
    expect((await call("GET", "/v1/emails", mine.target.secret)).status).toBe(200);
  });

  it("refuses a key without keys:write, and a key that has keys:write cannot be swapped by a key", async () => {
    const refused = await call("POST", `/v1/keys/${mine.target.id}/rotate`, mine.reader.secret, {});
    expect(refused.status).toBe(403);
    const self = await call("POST", `/v1/keys/${mine.manager.id}/rotate`, mine.manager.secret, {});
    expect(self.status).toBe(400);
    expect(self.body).toMatchObject({ error: { code: "invalid_scopes" } });
    expect((await call("GET", "/v1/emails", mine.manager.secret)).status).toBe(200);
  });
});
