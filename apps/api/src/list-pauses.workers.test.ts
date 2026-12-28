import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq, streamPauses } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/streams/pauses in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-069). Needs a migrated Postgres: set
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

describe("GET /v1/streams/pauses in the Worker", () => {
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
  let contactsOnlyA = { id: "", secret: "" };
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

  async function addPause(
    accountId: string,
    stream: "transactional" | "marketing",
    reason: "bounce_rate" | "complaint_rate" | "ses_block",
    at: string,
    lifted: boolean,
  ) {
    const [row] = await db
      .insert(streamPauses)
      .values({
        accountId,
        stream,
        reason,
        createdAt: new Date(at),
        ...(lifted ? { liftedAt: new Date("2026-12-30T09:00:00Z") } : {}),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Pauses Door A" }, { name: "Example Pauses Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    first = await addPause(a, "marketing", "bounce_rate", "2026-12-20T09:00:00Z", true);
    second = await addPause(a, "transactional", "ses_block", "2026-12-21T09:00:00Z", true);
    third = await addPause(a, "marketing", "complaint_rate", "2026-12-22T09:00:00Z", false);
    theirs = await addPause(b, "marketing", "bounce_rate", "2026-12-23T09:00:00Z", false);
    readerA = await makeKey(a, ["emails:read"]);
    contactsOnlyA = await makeKey(a, ["contacts:read"]);
    readerB = await makeKey(b, ["emails:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("lists the pauses, newest first, with the fields and nothing else", async () => {
    const answer = await get("/v1/streams/pauses", readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = json(answer.text) as { data: Record<string, unknown>[]; nextCursor: null };
    expect(body.data.map((row) => row.id)).toEqual([third, second, first]);
    expect(body.data[0]).toEqual({
      id: third,
      stream: "marketing",
      reason: "complaint_rate",
      pausedAt: "2026-12-22T09:00:00.000Z",
      liftedAt: null,
    });
    expect(body.data[1]).toMatchObject({
      stream: "transactional",
      reason: "ses_block",
      liftedAt: "2026-12-30T09:00:00.000Z",
    });
    expect(body.nextCursor).toBeNull();
  });

  it("walks the pauses page by page with the cursor from the page before", async () => {
    const page1 = await get("/v1/streams/pauses?limit=2", readerA.secret);
    const body1 = json(page1.text) as { data: { id: string }[]; nextCursor: string };
    expect(body1.data.map((row) => row.id)).toEqual([third, second]);
    const page2 = await get(
      `/v1/streams/pauses?limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`,
      readerA.secret,
    );
    const body2 = json(page2.text) as { data: { id: string }[]; nextCursor: null };
    expect(body2.data.map((row) => row.id)).toEqual([first]);
    expect(body2.nextCursor).toBeNull();
  });

  it("filters by stream and by status", async () => {
    const ids = async (query: string) =>
      (
        json((await get(`/v1/streams/pauses?${query}`, readerA.secret)).text) as {
          data: { id: string }[];
        }
      ).data.map((row) => row.id);
    expect(await ids("stream=marketing")).toEqual([third, first]);
    expect(await ids("stream=transactional")).toEqual([second]);
    expect(await ids("status=active")).toEqual([third]);
    expect(await ids("status=lifted")).toEqual([second, first]);
    expect(await ids("stream=marketing&status=lifted")).toEqual([first]);
  });

  it("never gives a pause of another account", async () => {
    const mine = await get("/v1/streams/pauses?limit=100", readerA.secret);
    expect(mine.text).not.toContain(theirs);
    const asB = json((await get("/v1/streams/pauses", readerB.secret)).text) as {
      data: { id: string }[];
    };
    expect(asB.data.map((row) => row.id)).toEqual([theirs]);
  });

  it("agrees with GET /v1/streams about the pause that is active", async () => {
    const streams = json((await get("/v1/streams", readerA.secret)).text) as {
      data: { stream: string; pause: { id: string } | null }[];
    };
    const marketing = streams.data.find((row) => row.stream === "marketing");
    expect(marketing?.pause?.id).toBe(third);
  });

  it("answers 403 missing_scope to a key that may not read emails", async () => {
    const answer = await get("/v1/streams/pauses", contactsOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/streams/pauses")).status).toBe(401);
    expect((await get("/v1/streams/pauses", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["emails:read"]);
    expect((await get("/v1/streams/pauses", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/streams/pauses", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?stream=bulk", 400, "invalid_request"],
    ["?status=revoked", 400, "invalid_request"],
    ["?page=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/streams/pauses${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, saying GET is allowed", async () => {
    const answer = await request("/v1/streams/pauses", readerA.secret, "POST");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET");
  });
});
