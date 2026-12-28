import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq, streamPauses } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/streams in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-064). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The stream status must not queue.");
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

describe("GET /v1/streams in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let c = "";
  let readerA = { id: "", secret: "" };
  let contactsOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let readerC = { id: "", secret: "" };
  let pauseA = "";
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

  const json = (text: string) => JSON.parse(text) as { data: unknown[] };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([
        { name: "Example Streams Door A" },
        { name: "Example Streams Door B" },
        { name: "Example Streams Door C" },
      ])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    c = accountIds[2] ?? "";
    const [first] = await db
      .insert(streamPauses)
      .values({ accountId: a, stream: "marketing", reason: "complaint_rate" })
      .returning();
    const [second] = await db
      .insert(streamPauses)
      .values({ accountId: b, stream: "transactional", reason: "ses_block" })
      .returning();
    // A lifted pause on account C. It must not count.
    await db
      .insert(streamPauses)
      .values({ accountId: c, stream: "marketing", reason: "bounce_rate", liftedAt: new Date() });
    pauseA = first?.id ?? "";
    pauseB = second?.id ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    contactsOnlyA = await makeKey(a, ["contacts:read"]);
    readerB = await makeKey(b, ["emails:read"]);
    readerC = await makeKey(c, ["emails:read"]);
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

  it("gives both streams, with the paused one and its reason", async () => {
    const answer = await get("/v1/streams", readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text).data).toEqual([
      { stream: "transactional", status: "running", pause: null },
      {
        stream: "marketing",
        status: "paused",
        pause: { id: pauseA, reason: "complaint_rate", pausedAt: expect.any(String) },
      },
    ]);
  });

  it("gives the pause of its own account only", async () => {
    const asB = await get("/v1/streams", readerB.secret);
    expect(asB.text).toContain(pauseB);
    expect(asB.text).not.toContain(pauseA);
    expect(json(asB.text).data).toEqual([
      {
        stream: "transactional",
        status: "paused",
        pause: { id: pauseB, reason: "ses_block", pausedAt: expect.any(String) },
      },
      { stream: "marketing", status: "running", pause: null },
    ]);
  });

  it("gives a lifted pause as running", async () => {
    const asC = await get("/v1/streams", readerC.secret);
    expect(json(asC.text).data).toEqual([
      { stream: "transactional", status: "running", pause: null },
      { stream: "marketing", status: "running", pause: null },
    ]);
  });

  it("answers 403 missing_scope to a key that may not read emails", async () => {
    const answer = await get("/v1/streams", contactsOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/streams")).status).toBe(401);
    expect((await get("/v1/streams", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["emails:read"]);
    expect((await get("/v1/streams", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/streams", doomed.secret)).status).toBe(401);
  });

  it("answers 400 for a query, and 405 for another method", async () => {
    expect((await get("/v1/streams?limit=5", readerA.secret)).status).toBe(400);
    const answer = await request("/v1/streams", readerA.secret, "POST");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET");
  });
});
