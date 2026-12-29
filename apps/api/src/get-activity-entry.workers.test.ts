import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/activity/{id} in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-073). Needs a migrated Postgres: set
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

describe("GET /v1/activity/{id} in the Worker", () => {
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
  let entryA = "";
  let entryB = "";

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

  const makeEntry = async (accountId: string, action: string) => {
    const [row] = await db
      .insert(activityLogEntries)
      .values({
        accountId,
        actorType: "key",
        actorId: "key_example",
        action,
        targetType: "message",
        targetId: "msg_example",
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  };

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Entry Door A" }, { name: "Example Entry Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["activity:read"]);
    sendOnlyA = await makeKey(a, ["emails:send", "emails:read"]);
    entryA = await makeEntry(a, "example.first");
    entryB = await makeEntry(b, "example.secret");
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives one entry with who, what, to what and when", async () => {
    const answer = await get(`/v1/activity/${entryA}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = json(answer.text);
    expect(body).toMatchObject({
      id: entryA,
      actorType: "key",
      actorId: "key_example",
      action: "example.first",
      targetType: "message",
      targetId: "msg_example",
    });
    expect(Object.keys(body).sort()).toEqual([
      "action",
      "actorId",
      "actorType",
      "createdAt",
      "id",
      "targetId",
      "targetType",
    ]);
  });

  it("gives the same entry as the list does", async () => {
    const list = json((await get("/v1/activity?action=example.first", readerA.secret)).text) as {
      data: { id: string }[];
    };
    const one = json((await get(`/v1/activity/${entryA}`, readerA.secret)).text);
    expect(one).toEqual(list.data.find((row) => row.id === entryA));
  });

  it("can read the entry that making a key wrote", async () => {
    const list = json((await get(`/v1/activity?targetId=${readerA.id}`, readerA.secret)).text) as {
      data: { id: string; action: string }[];
    };
    const made = list.data.find((row) => row.action === "api_key.created");
    expect(made).toBeDefined();
    const one = await get(`/v1/activity/${made?.id}`, readerA.secret);
    expect(one.status).toBe(200);
    expect(one.text).toContain(readerA.id);
  });

  it("answers the same 404 for an entry of another account as for one that does not exist", async () => {
    const foreign = await get(`/v1/activity/${entryB}`, readerA.secret);
    const missing = await get(`/v1/activity/act_${"A".repeat(24)}`, readerA.secret);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect(foreign.text).toContain("activity_not_found");
    expect(foreign.text).not.toContain("example.secret");
  });

  it("answers 404 for an ID that cannot be one of ours", async () => {
    for (const id of ["nonsense", "key_abcdefghijklmnopqrstuvwx", "api_key.created"]) {
      const answer = await get(`/v1/activity/${id}`, readerA.secret);
      expect(answer.status).toBe(404);
      expect(answer.text).toContain("activity_not_found");
    }
  });

  it("answers 403 missing_scope to a key that may not read the activity log", async () => {
    const answer = await get(`/v1/activity/${entryA}`, sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key and with a key we do not know", async () => {
    const path = `/v1/activity/${entryA}`;
    expect((await get(path)).status).toBe(401);
    expect((await get(path, `sk_${"Z".repeat(43)}`)).status).toBe(401);
  });

  it("gives the no-such-route answer for another method", async () => {
    const answer = await request(`/v1/activity/${entryA}`, readerA.secret, "DELETE");
    expect(answer.status).toBe(404);
    expect(answer.text).toContain("not_found");
  });

  it("writes nothing to the activity log when it reads", async () => {
    const count = async () =>
      (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, a)))
        .length;
    const before = await count();
    await get(`/v1/activity/${entryA}`, readerA.secret);
    expect(await count()).toBe(before);
  });
});
