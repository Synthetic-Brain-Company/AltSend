import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq, suppressions } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/suppressions in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-063). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The suppression list must not queue.");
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

describe("GET /v1/suppressions in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);
  let a = "";
  let b = "";
  let readerA = { id: "", secret: "" };
  let domainsOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let unsub = { id: "", email: "" };
  let bounce = { id: "", email: "" };
  let complaint = { id: "", email: "" };
  let theirs = { id: "", email: "" };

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

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  async function addEntry(
    accountId: string,
    name: string,
    reason: "unsubscribe" | "bounce" | "complaint",
    scope: "all" | "marketing",
    at: string,
  ) {
    const email = `${name}-${tag}@example.org`;
    const [row] = await db
      .insert(suppressions)
      .values({ accountId, email, reason, scope, createdAt: new Date(at) })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return { id: row.id, email };
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Suppressions Door A" }, { name: "Example Suppressions Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    unsub = await addEntry(a, "unsub", "unsubscribe", "marketing", "2026-12-20T09:00:00Z");
    bounce = await addEntry(a, "bounce", "bounce", "all", "2026-12-21T09:00:00Z");
    complaint = await addEntry(a, "complaint", "complaint", "all", "2026-12-22T09:00:00Z");
    theirs = await addEntry(b, "theirs", "bounce", "all", "2026-12-23T09:00:00Z");
    readerA = await makeKey(a, ["contacts:read"]);
    domainsOnlyA = await makeKey(a, ["domains:read"]);
    readerB = await makeKey(b, ["contacts:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("walks the entries page by page with the cursor from the page before, newest first", async () => {
    const first = await get("/v1/suppressions?limit=2", readerA.secret);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const firstBody = json(first.text) as { data: { id: string }[]; nextCursor: string };
    expect(firstBody.data.map((row) => row.id)).toEqual([complaint.id, bounce.id]);
    expect(firstBody.data[1]).toEqual({
      id: bounce.id,
      email: bounce.email,
      reason: "bounce",
      scope: "all",
      createdAt: "2026-12-21T09:00:00.000Z",
    });

    const second = await get(
      `/v1/suppressions?limit=2&cursor=${encodeURIComponent(firstBody.nextCursor)}`,
      readerA.secret,
    );
    const secondBody = json(second.text) as { data: { id: string }[]; nextCursor: null };
    expect(secondBody.data.map((row) => row.id)).toEqual([unsub.id]);
    expect(secondBody.nextCursor).toBeNull();
  });

  it("filters by reason and by scope", async () => {
    const byReason = json(
      (await get("/v1/suppressions?reason=unsubscribe", readerA.secret)).text,
    ) as {
      data: { id: string }[];
    };
    expect(byReason.data.map((row) => row.id)).toEqual([unsub.id]);
    const byScope = json((await get("/v1/suppressions?scope=all", readerA.secret)).text) as {
      data: { id: string }[];
    };
    expect(byScope.data.map((row) => row.id)).toEqual([complaint.id, bounce.id]);
  });

  it("never gives an entry of another account", async () => {
    const mine = await get("/v1/suppressions?limit=100", readerA.secret);
    expect(mine.text).not.toContain(theirs.id);
    expect(mine.text).not.toContain(theirs.email);
    const asB = json((await get("/v1/suppressions", readerB.secret)).text) as {
      data: { id: string }[];
    };
    expect(asB.data.map((row) => row.id)).toEqual([theirs.id]);
  });

  it("answers 403 missing_scope to a key that may not read contacts", async () => {
    const answer = await get("/v1/suppressions", domainsOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/suppressions")).status).toBe(401);
    expect((await get("/v1/suppressions", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["contacts:read"]);
    expect((await get("/v1/suppressions", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/suppressions", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?reason=spam", 400, "invalid_request"],
    ["?scope=none", 400, "invalid_request"],
    ["?page=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/suppressions${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, saying GET and POST are allowed", async () => {
    const answer = await request("/v1/suppressions", readerA.secret, "PUT");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET, POST");
  });
});
