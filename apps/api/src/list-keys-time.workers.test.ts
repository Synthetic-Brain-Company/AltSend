import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The time range of GET /v1/keys in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-082). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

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

describe("GET /v1/keys with a time range in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;
  let ids: string[] = [];
  let otherAccountId = "";
  let readerA = { id: "", secret: "" };
  // The tag keeps these addresses apart from the ones other test files make in the same database.
  const tag = Math.random().toString(36).slice(2, 10);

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

  // A key with a set time. Its name has the tag, so the test can tell it from the reader key.
  async function addEntry(accountId: string, at: string) {
    const n = ++counter;
    const [key] = await db
      .insert(apiKeys)
      .values({
        accountId,
        name: `ktime-${tag}-${n}`,
        // A hash that no real key has.
        keyHash: `${"d".repeat(60)}${String(n).padStart(4, "0")}`,
        last4: "ab12",
        scopes: ["emails:read"],
        createdAt: new Date(at),
      })
      .returning();
    if (!key) throw new Error("Setup failed.");
    return key.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Keys Time Door A" }, { name: "Example Keys Time Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["keys:read"]);
    // Three contacts of account A, one a day, on the 20th, 21st and 22nd. The list is newest first.
    const d20 = await addEntry(a, "2026-12-20T09:00:00.000000Z");
    const d21 = await addEntry(a, "2026-12-21T09:00:00.000000Z");
    const d22 = await addEntry(a, "2026-12-22T09:00:00.000000Z");
    ids = [d22, d21, d20];
    otherAccountId = await addEntry(b, "2026-12-21T09:30:00.000000Z");
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const read = async (query: string) =>
    (
      JSON.parse((await get(`/v1/keys?${query}`, readerA.secret)).text) as {
        data: { id: string; name: string }[];
      }
    ).data
      .filter((row) => row.name.startsWith(`ktime-${tag}-`))
      .map((row) => row.id);

  it("gives only the keys inside the window: since is included and until is not", async () => {
    expect(await read("since=2026-12-21T09:00:00Z")).toEqual([ids[0], ids[1]]);
    expect(await read("until=2026-12-22T09:00:00Z")).toEqual([ids[1], ids[2]]);
    expect(await read("since=2026-12-21T09:00:00Z&until=2026-12-22T09:00:00Z")).toEqual([ids[1]]);
  });

  it("gives an empty page for a window where since is after until", async () => {
    expect(await read("since=2026-12-22T09:00:00Z&until=2026-12-21T09:00:00Z")).toEqual([]);
  });

  it("gives all the keys of the account when no time is sent", async () => {
    expect(await read("")).toEqual(ids);
  });

  it("takes times with milliseconds", async () => {
    expect(await read("since=2026-12-21T09:00:00.000Z&until=2026-12-22T08:59:59.999Z")).toEqual([
      ids[1],
    ]);
  });

  it("pages through a window with the cursor", async () => {
    const first = JSON.parse(
      (
        await get(
          "/v1/keys?limit=1&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z",
          readerA.secret,
        )
      ).text,
    ) as { data: { id: string }[]; nextCursor: string | null };
    expect(first.data.map((row) => row.id)).toEqual([ids[0]]);
    expect(first.nextCursor).not.toBeNull();
    const second = JSON.parse(
      (
        await get(
          `/v1/keys?limit=1&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z&cursor=${first.nextCursor}`,
          readerA.secret,
        )
      ).text,
    ) as { data: { id: string }[]; nextCursor: string | null };
    expect(second.data.map((row) => row.id)).toEqual([ids[1]]);
  });

  it("never gives a key of another account inside the window", async () => {
    const all = await read("since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z");
    expect(all).not.toContain(otherAccountId);
  });

  it.each([
    "?since=2026-12-22T09:00:00",
    "?since=2026-12-22",
    "?until=2026-02-30T09:00:00Z",
    "?until=yesterday",
    "?since=",
  ])("answers 400 invalid_request for %s", async (query) => {
    const answer = await get(`/v1/keys${query}`, readerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("invalid_request");
  });
});
