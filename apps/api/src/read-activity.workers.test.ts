import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/activity in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-066). Needs a migrated Postgres: set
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

describe("GET /v1/activity in the Worker", () => {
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
  let sendOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let first = "";
  let second = "";
  let third = "";
  let theirs = "";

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

  async function addEntry(accountId: string, action: string, at: string) {
    const [row] = await db
      .insert(activityLogEntries)
      .values({
        accountId,
        actorType: "person",
        actorId: "usr_example",
        action,
        targetType: "thing",
        targetId: `thing-${tag}`,
        createdAt: new Date(at),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Activity Door A" }, { name: "Example Activity Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    first = await addEntry(a, `test.first.${tag}`, "2026-12-20T09:00:00Z");
    second = await addEntry(a, `test.second.${tag}`, "2026-12-21T09:00:00Z");
    third = await addEntry(a, `test.third.${tag}`, "2026-12-22T09:00:00Z");
    theirs = await addEntry(b, `test.theirs.${tag}`, "2026-12-23T09:00:00Z");
    readerA = await makeKey(a, ["activity:read"]);
    sendOnlyA = await makeKey(a, ["emails:send"]);
    readerB = await makeKey(b, ["activity:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("walks the entries page by page with the cursor from the page before, newest first", async () => {
    // The target ID is shared by the three entries, so the other entries (the keys that this test
    // made) are left out.
    const query = `targetType=thing&targetId=thing-${tag}`;
    const page1 = await get(`/v1/activity?limit=2&${query}`, readerA.secret);
    expect(page1.status).toBe(200);
    expect(page1.headers.get("cache-control")).toBe("no-store");
    const body1 = json(page1.text) as { data: { id: string }[]; nextCursor: string };
    expect(body1.data.map((row) => row.id)).toEqual([third, second]);
    expect(body1.data[1]).toEqual({
      id: second,
      actorType: "person",
      actorId: "usr_example",
      action: `test.second.${tag}`,
      targetType: "thing",
      targetId: `thing-${tag}`,
      createdAt: "2026-12-21T09:00:00.000Z",
    });
    const page2 = await get(
      `/v1/activity?limit=2&${query}&cursor=${encodeURIComponent(body1.nextCursor)}`,
      readerA.secret,
    );
    const body2 = json(page2.text) as { data: { id: string }[]; nextCursor: null };
    expect(body2.data.map((row) => row.id)).toEqual([first]);
    expect(body2.nextCursor).toBeNull();
  });

  it("shows the keys that were made, as the log of key creation", async () => {
    const answer = await get("/v1/activity?action=api_key.created&limit=100", readerA.secret);
    const body = json(answer.text) as {
      data: { actorType: string; targetType: string; targetId: string }[];
    };
    const targets = body.data.map((row) => row.targetId);
    expect(targets).toEqual(expect.arrayContaining([readerA.id, sendOnlyA.id]));
    expect(targets).not.toContain(readerB.id);
    expect(body.data.every((row) => row.targetType === "api_key")).toBe(true);
  });

  it("filters by action, by actor type and by target", async () => {
    const byAction = json(
      (await get(`/v1/activity?action=test.second.${tag}`, readerA.secret)).text,
    ) as { data: { id: string }[] };
    expect(byAction.data.map((row) => row.id)).toEqual([second]);
    const byActor = json(
      (await get(`/v1/activity?actorType=person&targetId=thing-${tag}`, readerA.secret)).text,
    ) as { data: unknown[] };
    expect(byActor.data).toHaveLength(3);
    const noMatch = json(
      (await get(`/v1/activity?actorType=agent&targetId=thing-${tag}`, readerA.secret)).text,
    ) as { data: unknown[] };
    expect(noMatch.data).toEqual([]);
  });

  it("never gives an entry of another account", async () => {
    const mine = await get("/v1/activity?limit=100", readerA.secret);
    expect(mine.text).not.toContain(theirs);
    expect(mine.text).not.toContain(`test.theirs.${tag}`);
    const asB = json(
      (await get(`/v1/activity?action=test.theirs.${tag}`, readerB.secret)).text,
    ) as {
      data: { id: string }[];
    };
    expect(asB.data.map((row) => row.id)).toEqual([theirs]);
  });

  it("does not write to the log when it reads it", async () => {
    const count = async () =>
      (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, a)))
        .length;
    const before = await count();
    await get("/v1/activity", readerA.secret);
    await get("/v1/activity", readerA.secret);
    expect(await count()).toBe(before);
  });

  it("answers 403 missing_scope to a key that may not read the log", async () => {
    const answer = await get("/v1/activity", sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/activity")).status).toBe(401);
    expect((await get("/v1/activity", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["activity:read"]);
    expect((await get("/v1/activity", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/activity", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?actorType=robot", 400, "invalid_request"],
    ["?action=a%20b", 400, "invalid_request"],
    ["?page=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/activity${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, saying GET is allowed", async () => {
    const answer = await request("/v1/activity", readerA.secret, "POST");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET");
  });
});
