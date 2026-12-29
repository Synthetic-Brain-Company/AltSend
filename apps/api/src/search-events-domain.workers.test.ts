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

// The domain filter of GET /v1/events in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres through
// a Hyperdrive binding (D-086). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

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

describe("GET /v1/events for one domain in the Worker", () => {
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
  // Account A: domain one has two emails and so two events, domain two has one email and one event.
  let one = { domainId: "", events: [] as string[] };
  let two = { domainId: "", events: [] as string[] };
  let theirs = { domainId: "", event: "" };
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
    at: string,
  ): Promise<string> {
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: `evdomain-${tag}`,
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
        sourceEventId: `evdomain-${tag}-${++counter}`,
        occurredAt: new Date(at),
      })
      .returning();
    if (!event) throw new Error("Setup failed.");
    return event.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Events Domain Door A" }, { name: "Example Events Domain Door B" }])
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
        { accountId: a, email: `evdomain-${tag}-1@example.org` },
        { accountId: b, email: `evdomain-${tag}-2@example.org` },
      ])
      .returning();
    const ca = contactRows[0]?.id ?? "";
    const cb = contactRows[1]?.id ?? "";
    const e20 = await addEvent(a, d1, ca, "2026-12-20T09:00:00.000Z");
    const e21 = await addEvent(a, d2, ca, "2026-12-21T09:00:00.000Z");
    const e22 = await addEvent(a, d1, ca, "2026-12-22T09:00:00.000Z");
    one = { domainId: d1, events: [e22, e20] };
    two = { domainId: d2, events: [e21] };
    theirs = { domainId: d3, event: await addEvent(b, d3, cb, "2026-12-21T09:30:00.000Z") };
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

  it("gives only the events of the emails sent from the domain that was asked for, newest first", async () => {
    expect((await read(`domainId=${one.domainId}`)).data.map((row) => row.id)).toEqual(one.events);
    expect((await read(`domainId=${two.domainId}`)).data.map((row) => row.id)).toEqual(two.events);
  });

  it("gives all the events of the account when no domain is sent", async () => {
    const page = await read("limit=100");
    const mine = page.data.filter((row) => [...one.events, ...two.events].includes(row.id));
    expect(mine.map((row) => row.id)).toEqual([one.events[0], two.events[0], one.events[1]]);
  });

  it("pages through the events of one domain with the cursor", async () => {
    const first = await read(`limit=1&domainId=${one.domainId}`);
    expect(first.data.map((row) => row.id)).toEqual([one.events[0]]);
    expect(first.nextCursor).not.toBeNull();
    const second = await read(`limit=1&domainId=${one.domainId}&cursor=${first.nextCursor}`);
    expect(second.data.map((row) => row.id)).toEqual([one.events[1]]);
    expect(second.nextCursor).toBeNull();
  });

  it("works with a time range", async () => {
    const page = await read(`domainId=${one.domainId}&until=2026-12-21T00:00:00Z`);
    expect(page.data.map((row) => row.id)).toEqual([one.events[1]]);
  });

  it("gives an empty page for a domain of another account, the same as for one that does not exist", async () => {
    const foreign = await get(`/v1/events?domainId=${theirs.domainId}`, readerA.secret);
    const missing = await get(`/v1/events?domainId=dom_${"A".repeat(24)}`, readerA.secret);
    expect(foreign.status).toBe(200);
    expect(foreign.text).toBe(missing.text);
    expect(JSON.parse(foreign.text)).toEqual({ data: [], nextCursor: null });
    expect(foreign.text).not.toContain(theirs.event);
  });

  it.each([
    "?domainId=nonsense",
    "?domainId=msg_abcdefghijklmnopqrstuvwx",
    "?domainId=mail.example.com",
    "?domainId=",
  ])("answers 400 invalid_request for %s", async (query) => {
    const answer = await get(`/v1/events${query}`, readerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("invalid_request");
  });
});
