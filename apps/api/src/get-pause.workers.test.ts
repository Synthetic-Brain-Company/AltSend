import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq, streamPauses } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/streams/pauses/{id} in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-075). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The pause read must not queue.");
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

describe("GET /v1/streams/pauses/{id} in the Worker", () => {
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
  let activeA = "";
  let liftedA = "";
  let pauseB = "";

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

  const makePause = async (
    accountId: string,
    stream: "transactional" | "marketing",
    lifted: boolean,
  ) => {
    const [row] = await db
      .insert(streamPauses)
      .values({
        accountId,
        stream,
        reason: "bounce_rate",
        ...(lifted ? { liftedAt: new Date("2026-12-02T00:00:00.000Z") } : {}),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  };

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Pause Door A" }, { name: "Example Pause Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    sendOnlyA = await makeKey(a, ["emails:send"]);
    activeA = await makePause(a, "marketing", false);
    liftedA = await makePause(a, "transactional", true);
    pauseB = await makePause(b, "marketing", false);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an active pause with no lift time", async () => {
    const answer = await get(`/v1/streams/pauses/${activeA}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = json(answer.text);
    expect(body).toMatchObject({
      id: activeA,
      stream: "marketing",
      reason: "bounce_rate",
      liftedAt: null,
    });
    expect(Object.keys(body).sort()).toEqual(["id", "liftedAt", "pausedAt", "reason", "stream"]);
  });

  it("gives a lifted pause with the time it was lifted", async () => {
    const answer = await get(`/v1/streams/pauses/${liftedA}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(json(answer.text)).toMatchObject({
      stream: "transactional",
      liftedAt: "2026-12-02T00:00:00.000Z",
    });
  });

  it("gives the same pause as the list does", async () => {
    const list = json((await get("/v1/streams/pauses?limit=100", readerA.secret)).text) as {
      data: { id: string }[];
    };
    for (const id of [activeA, liftedA]) {
      const one = json((await get(`/v1/streams/pauses/${id}`, readerA.secret)).text);
      expect(one).toEqual(list.data.find((row) => row.id === id));
    }
  });

  it("answers the same 404 for a pause of another account as for one that does not exist", async () => {
    const foreign = await get(`/v1/streams/pauses/${pauseB}`, readerA.secret);
    const missing = await get(`/v1/streams/pauses/pau_${"A".repeat(24)}`, readerA.secret);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect(foreign.text).toContain("pause_not_found");
  });

  it("answers 404 for an ID that cannot be one of ours", async () => {
    for (const id of ["nonsense", "evt_abcdefghijklmnopqrstuvwx", "marketing"]) {
      const answer = await get(`/v1/streams/pauses/${id}`, readerA.secret);
      expect(answer.status).toBe(404);
      expect(answer.text).toContain("pause_not_found");
    }
  });

  it("answers 403 missing_scope to a key that may not read emails", async () => {
    const answer = await get(`/v1/streams/pauses/${activeA}`, sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key and with a key we do not know", async () => {
    const path = `/v1/streams/pauses/${activeA}`;
    expect((await get(path)).status).toBe(401);
    expect((await get(path, `sk_${"Z".repeat(43)}`)).status).toBe(401);
  });

  it("gives the no-such-route answer for another method", async () => {
    const answer = await request(`/v1/streams/pauses/${activeA}`, readerA.secret, "DELETE");
    expect(answer.status).toBe(404);
    expect(answer.text).toContain("not_found");
  });

  it("keeps the list route as it was: the list still answers on its own path", async () => {
    const answer = await get("/v1/streams/pauses", readerA.secret);
    expect(answer.status).toBe(200);
    expect(json(answer.text)).toHaveProperty("data");
  });
});
