import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  sql,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The time range of GET /v1/emails in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-077). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The list route must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function get(path: string, secret?: string) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

describe("GET /v1/emails with a time range in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let domainA = "";
  let domainB = "";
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

  async function addMessage(accountId: string, domainId: string, at: string, subject = "Example") {
    const to = `list-${tag}-${++counter}@example.org`;
    const [contact] = await db.insert(contacts).values({ accountId, email: to }).returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        fromName: "Example Team",
        subject,
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    await db.execute(
      sql`update messages set created_at = ${at}::timestamptz where id = ${message.id}`,
    );
    return { id: message.id, to };
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example List Time Door A" }, { name: "Example List Time Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    const domainRows = await db
      .insert(domains)
      .values([
        { accountId: a, name: "verified.example.com", status: "verified" },
        { accountId: b, name: "other.example.com", status: "verified" },
      ])
      .returning();
    domainA = domainRows[0]?.id ?? "";
    domainB = domainRows[1]?.id ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    // Three emails of account A, one a day, on the 20th, 21st and 22nd. The list is newest first.
    const d20 = await addMessage(a, domainA, "2026-12-20T09:00:00.000000Z", `time-${tag}`);
    const d21 = await addMessage(a, domainA, "2026-12-21T09:00:00.000000Z", `time-${tag}`);
    const d22 = await addMessage(a, domainA, "2026-12-22T09:00:00.000000Z", `time-${tag}`);
    ids = [d22.id, d21.id, d20.id];
    otherAccountId = (await addMessage(b, domainB, "2026-12-21T09:30:00.000000Z", `time-${tag}`))
      .id;
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const read = async (query: string) =>
    (
      JSON.parse((await get(`/v1/emails?${query}`, readerA.secret)).text) as {
        data: { id: string; subject: string }[];
      }
    ).data
      .filter((row) => row.subject === `time-${tag}`)
      .map((row) => row.id);

  it("gives only the emails inside the window: since is included and until is not", async () => {
    expect(await read("since=2026-12-21T09:00:00Z")).toEqual([ids[0], ids[1]]);
    expect(await read("until=2026-12-22T09:00:00Z")).toEqual([ids[1], ids[2]]);
    expect(await read("since=2026-12-21T09:00:00Z&until=2026-12-22T09:00:00Z")).toEqual([ids[1]]);
  });

  it("gives an empty page for a window where since is after until", async () => {
    expect(await read("since=2026-12-22T09:00:00Z&until=2026-12-21T09:00:00Z")).toEqual([]);
  });

  it("gives all the emails of the account when no time is sent", async () => {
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
          "/v1/emails?limit=1&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z",
          readerA.secret,
        )
      ).text,
    ) as { data: { id: string }[]; nextCursor: string | null };
    expect(first.data.map((row) => row.id)).toEqual([ids[0]]);
    expect(first.nextCursor).not.toBeNull();
    const second = JSON.parse(
      (
        await get(
          `/v1/emails?limit=1&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z&cursor=${first.nextCursor}`,
          readerA.secret,
        )
      ).text,
    ) as { data: { id: string }[] };
    expect(second.data.map((row) => row.id)).toEqual([ids[1]]);
  });

  it("never gives an email of another account inside the window", async () => {
    const found = await read("since=2026-12-21T00:00:00Z&until=2026-12-22T00:00:00Z");
    expect(found).toEqual([ids[1]]);
    expect(found).not.toContain(otherAccountId);
  });

  it.each([
    "?since=yesterday",
    "?until=2026-02-30T00:00:00Z",
    "?since=2026-12-22T09:00:00",
    "?since=2026-12-22T09:00:00Z&since=2026-12-23T09:00:00Z",
  ])("answers 400 invalid_request for %s", async (query) => {
    const answer = await get(`/v1/emails${query}`, readerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("invalid_request");
  });
});
