import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq, streamPauses } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The time range of GET /v1/streams/pauses in the real Cloudflare runtime: the Worker, Hono, core
// and a real Postgres through a Hyperdrive binding (D-097). Needs a migrated Postgres: set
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

describe("GET /v1/streams/pauses with a lift time window in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let ids: string[] = [];
  let activeId = "";
  let otherAccountId = "";
  let readerA = { id: "", secret: "" };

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

  // `lifted` is null for a pause that is still on. Only one pause may be on in a stream.
  async function addEntry(
    accountId: string,
    at: string,
    lifted: string | null,
    stream = "marketing",
  ) {
    const [pause] = await db
      .insert(streamPauses)
      .values({
        accountId,
        stream: stream === "transactional" ? "transactional" : "marketing",
        reason: "bounce_rate",
        createdAt: new Date(at),
        ...(lifted === null ? {} : { liftedAt: new Date(lifted) }),
      })
      .returning();
    if (!pause) throw new Error("Setup failed.");
    return pause.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Pauses Lift Door A" }, { name: "Example Pauses Lift Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    // Three lifted pauses of account A. They began on the 10th, 11th and 12th, and were lifted on
    // the 20th, 22nd and 21st. One more is still on (a transactional pause, begun on the 13th).
    const p10 = await addEntry(a, "2026-12-10T09:00:00.000Z", "2026-12-20T09:00:00.000Z");
    const p11 = await addEntry(a, "2026-12-11T09:00:00.000Z", "2026-12-22T09:00:00.000Z");
    const p12 = await addEntry(a, "2026-12-12T09:00:00.000Z", "2026-12-21T09:00:00.000Z");
    const p13 = await addEntry(a, "2026-12-13T09:00:00.000Z", null, "transactional");
    ids = [p12, p11, p10];
    activeId = p13;
    otherAccountId = await addEntry(b, "2026-12-11T09:30:00.000Z", "2026-12-21T09:30:00.000Z");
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

  const read = async (query: string) =>
    (
      JSON.parse((await get(`/v1/streams/pauses?${query}`, readerA.secret)).text) as {
        data: { id: string }[];
      }
    ).data.map((row) => row.id);

  it("gives only the pauses lifted inside the window: liftedSince is included and liftedUntil is not", async () => {
    expect(await read("liftedSince=2026-12-21T09:00:00Z")).toEqual([ids[0], ids[1]]);
    expect(await read("liftedUntil=2026-12-22T09:00:00Z")).toEqual([ids[0], ids[2]]);
    expect(await read("liftedSince=2026-12-21T09:00:00Z&liftedUntil=2026-12-22T09:00:00Z")).toEqual(
      [ids[0]],
    );
  });

  it("uses the lift time, not the time the pause began", async () => {
    expect(await read("liftedSince=2026-12-10T00:00:00Z&liftedUntil=2026-12-14T00:00:00Z")).toEqual(
      [],
    );
  });

  it("never gives a pause that is still on when a lift time is sent", async () => {
    expect(await read("")).toContain(activeId);
    expect(await read("liftedSince=2026-01-01T00:00:00Z")).not.toContain(activeId);
    expect(await read("liftedUntil=2027-01-01T00:00:00Z")).not.toContain(activeId);
  });

  it("gives an empty page for a window where liftedSince is after liftedUntil", async () => {
    expect(await read("liftedSince=2026-12-22T09:00:00Z&liftedUntil=2026-12-21T09:00:00Z")).toEqual(
      [],
    );
  });

  it("pages through a window with the cursor", async () => {
    const first = JSON.parse(
      (await get("/v1/streams/pauses?limit=1&liftedSince=2026-12-20T00:00:00Z", readerA.secret))
        .text,
    ) as { data: { id: string }[]; nextCursor: string | null };
    expect(first.data.map((row) => row.id)).toEqual([ids[0]]);
    expect(first.nextCursor).not.toBeNull();
    const second = JSON.parse(
      (
        await get(
          `/v1/streams/pauses?limit=1&liftedSince=2026-12-20T00:00:00Z&cursor=${first.nextCursor}`,
          readerA.secret,
        )
      ).text,
    ) as { data: { id: string }[]; nextCursor: string | null };
    expect(second.data.map((row) => row.id)).toEqual([ids[1]]);
  });

  it("works with the start time window", async () => {
    expect(await read("liftedSince=2026-12-20T00:00:00Z&until=2026-12-12T00:00:00Z")).toEqual([
      ids[1],
      ids[2],
    ]);
  });

  it("never gives a pause of another account", async () => {
    const found = await read("liftedSince=2026-12-21T00:00:00Z&liftedUntil=2026-12-22T00:00:00Z");
    expect(found).toEqual([ids[0]]);
    expect(found).not.toContain(otherAccountId);
  });

  it.each([
    "?liftedSince=2026-12-22",
    "?liftedUntil=2026-12-22T09:00:00+02:00",
    "?liftedSince=2026-02-30T09:00:00Z",
    "?liftedSince=",
    "?liftedSince=2026-12-20T00:00:00Z&liftedSince=2026-12-21T00:00:00Z",
  ])("answers 400 invalid_request for %s", async (query) => {
    const answer = await get(`/v1/streams/pauses${query}`, readerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("invalid_request");
  });
});
