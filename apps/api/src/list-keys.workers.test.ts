import { env } from "cloudflare:workers";
import { createApiKey, hashKeySecret, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/keys in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-067). Needs a migrated Postgres: set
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

describe("GET /v1/keys in the Worker", () => {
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
  let readerB = { id: "", secret: "" };
  let revokedA = { id: "", secret: "" };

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
      .values([{ name: "Example Keys Door A" }, { name: "Example Keys Door B" }])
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

  it("lists the keys of the account, newest first, with their scopes and last 4 characters", async () => {
    const answer = await get("/v1/keys", readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = json(answer.text) as {
      data: {
        id: string;
        name: string;
        last4: string;
        scopes: string[];
        revokedAt: string | null;
      }[];
      nextCursor: null;
    };
    expect(body.data.map((row) => row.id)).toEqual([revokedA.id, sendOnlyA.id, readerA.id]);
    expect(body.nextCursor).toBeNull();
    const send = body.data[1];
    expect(send).toMatchObject({
      id: sendOnlyA.id,
      name: "Send only A",
      last4: sendOnlyA.secret.slice(-4),
      scopes: ["emails:send", "emails:read"],
      revokedAt: null,
    });
    expect(Object.keys(send ?? {}).sort()).toEqual([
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
    expect(body.data[0]?.revokedAt).toEqual(expect.any(String));
  });

  it("never shows a secret or a hash, not even for the key that is asking", async () => {
    const answer = await get("/v1/keys?limit=100", readerA.secret);
    for (const key of [readerA, sendOnlyA, revokedA]) {
      expect(answer.text).not.toContain(key.secret);
      expect(answer.text).not.toContain(key.secret.slice(3));
      expect(answer.text).not.toContain(await hashKeySecret(key.secret));
    }
    expect(answer.text).not.toMatch(/hash/i);
  });

  it("walks the keys page by page with the cursor from the page before", async () => {
    const page1 = await get("/v1/keys?limit=2", readerA.secret);
    const body1 = json(page1.text) as { data: { id: string }[]; nextCursor: string };
    expect(body1.data.map((row) => row.id)).toEqual([revokedA.id, sendOnlyA.id]);
    const page2 = await get(
      `/v1/keys?limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`,
      readerA.secret,
    );
    const body2 = json(page2.text) as { data: { id: string }[]; nextCursor: null };
    expect(body2.data.map((row) => row.id)).toEqual([readerA.id]);
    expect(body2.nextCursor).toBeNull();
  });

  it("filters by status", async () => {
    const active = json((await get("/v1/keys?status=active", readerA.secret)).text) as {
      data: { id: string }[];
    };
    expect(active.data.map((row) => row.id)).toEqual([sendOnlyA.id, readerA.id]);
    const revoked = json((await get("/v1/keys?status=revoked", readerA.secret)).text) as {
      data: { id: string }[];
    };
    expect(revoked.data.map((row) => row.id)).toEqual([revokedA.id]);
  });

  it("never gives a key of another account", async () => {
    const mine = await get("/v1/keys?limit=100", readerA.secret);
    expect(mine.text).not.toContain(readerB.id);
    expect(mine.text).not.toContain("Reader B");
    const asB = json((await get("/v1/keys", readerB.secret)).text) as { data: { id: string }[] };
    expect(asB.data.map((row) => row.id)).toEqual([readerB.id]);
  });

  it("answers 403 missing_scope to a key that may not read keys", async () => {
    const answer = await get("/v1/keys", sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/keys")).status).toBe(401);
    expect((await get("/v1/keys", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["keys:read"]);
    expect((await get("/v1/keys", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/keys", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?status=deleted", 400, "invalid_request"],
    ["?page=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/keys${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, saying GET and POST are allowed", async () => {
    const answer = await request("/v1/keys", readerA.secret, "PUT");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET, POST");
  });
});
