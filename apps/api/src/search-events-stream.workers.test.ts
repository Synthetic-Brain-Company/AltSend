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
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The stream filter of GET /v1/events in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres through
// a Hyperdrive binding (D-092). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The event search must not queue.");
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

describe("GET /v1/events for one stream in the Worker", () => {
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
  let readerA = { id: "", secret: "" };
  // Account A: the transactional stream has two emails and so two events, the marketing stream has
  // one email and one event.
  let transactional = { events: [] as string[] };
  let marketing = { events: [] as string[] };
  let theirs = { event: "" };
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

  async function addEvent(
    accountId: string,
    domainId: string,
    contactId: string,
    stream: "transactional" | "marketing",
    at: string,
  ): Promise<string> {
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId,
        stream,
        fromAddress: "hello@verified.example.com",
        subject: `evstream-${tag}`,
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    const [event] = await db
      .insert(emailEvents)
      .values({
        accountId,
        messageId: message.id,
        type: "delivered",
        sourceEventId: `evstream-${tag}-${++counter}`,
        occurredAt: new Date(at),
      })
      .returning();
    if (!event) throw new Error("Setup failed.");
    return event.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Events Stream Door A" }, { name: "Example Events Stream Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    const domainRows = await db
      .insert(domains)
      .values([
        { accountId: a, name: `one-${tag}.example.com`, status: "verified" },
        { accountId: a, name: `two-${tag}.example.com`, status: "verified" },
        { accountId: b, name: `other-${tag}.example.com`, status: "verified" },
      ])
      .returning();
    const d1 = domainRows[0]?.id ?? "";
    const d2 = domainRows[1]?.id ?? "";
    const d3 = domainRows[2]?.id ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    const contactRows = await db
      .insert(contacts)
      .values([
        { accountId: a, email: `evstream-${tag}-1@example.org` },
        { accountId: b, email: `evstream-${tag}-2@example.org` },
      ])
      .returning();
    const ca = contactRows[0]?.id ?? "";
    const cb = contactRows[1]?.id ?? "";
    const e20 = await addEvent(a, d1, ca, "transactional", "2026-12-20T09:00:00.000Z");
    const e21 = await addEvent(a, d1, ca, "marketing", "2026-12-21T09:00:00.000Z");
    const e22 = await addEvent(a, d2, ca, "transactional", "2026-12-22T09:00:00.000Z");
    transactional = { events: [e22, e20] };
    marketing = { events: [e21] };
    theirs = { event: await addEvent(b, d3, cb, "marketing", "2026-12-21T09:30:00.000Z") };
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
    JSON.parse((await get(`/v1/events?${query}`, readerA.secret)).text) as {
      data: { id: string }[];
      nextCursor: string | null;
    };

  it("gives only the events of the emails in the stream that was asked for, newest first", async () => {
    expect((await read("stream=transactional")).data.map((row) => row.id)).toEqual(
      transactional.events,
    );
    expect((await read("stream=marketing")).data.map((row) => row.id)).toEqual(marketing.events);
  });

  it("gives all the events of the account when no stream is sent", async () => {
    const page = await read("limit=100");
    const mine = page.data.filter((row) =>
      [...transactional.events, ...marketing.events].includes(row.id),
    );
    expect(mine.map((row) => row.id)).toEqual([
      transactional.events[0],
      marketing.events[0],
      transactional.events[1],
    ]);
  });

  it("pages through the events of one stream with the cursor", async () => {
    const first = await read("limit=1&stream=transactional");
    expect(first.data.map((row) => row.id)).toEqual([transactional.events[0]]);
    expect(first.nextCursor).not.toBeNull();
    const second = await read(`limit=1&stream=transactional&cursor=${first.nextCursor}`);
    expect(second.data.map((row) => row.id)).toEqual([transactional.events[1]]);
    expect(second.nextCursor).toBeNull();
  });

  it("works with a time range", async () => {
    const page = await read("stream=transactional&until=2026-12-21T00:00:00Z");
    expect(page.data.map((row) => row.id)).toEqual([transactional.events[1]]);
  });

  it("never gives an event of the mail of another account", async () => {
    const page = await get("/v1/events?stream=marketing", readerA.secret);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain(theirs.event);
    expect((await read("stream=marketing")).data).toHaveLength(1);
  });

  it.each([
    "?stream=nonsense",
    "?stream=Marketing",
    "?stream=",
    "?stream=marketing&stream=transactional",
  ])("answers 400 invalid_request for %s", async (query) => {
    const answer = await get(`/v1/events${query}`, readerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("invalid_request");
  });
});
