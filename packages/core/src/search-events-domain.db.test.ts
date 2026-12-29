import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { searchEventsAs } from "./search-events.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type EventType =
  "delivered" | "hard_bounce" | "soft_bounce" | "complaint" | "reject" | "delivery_delay";

describe("searchEventsAs for one domain", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Events Domain ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `eventcontact${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: account.id,
        domainId: domain.id,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return {
      accountId: account.id,
      domainId: domain.id,
      contactId: contact.id,
      messageId: message.id,
      address: contact.email,
    };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  const caller = (setup: Setup, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes,
  });

  // Adds one event. `at` is when it happened, to the microsecond, as Postgres text.
  async function addEvent(
    setup: Setup,
    options: { at?: string; type?: EventType; messageId?: string; id?: string } = {},
  ) {
    const [event] = await db
      .insert(emailEvents)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId: setup.accountId,
        messageId: options.messageId ?? setup.messageId,
        type: options.type ?? "delivered",
        sourceEventId: `search-source-${++counter}`,
        occurredAt: new Date("2026-12-01T00:00:00.000Z"),
      })
      .returning();
    if (!event) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update email_events set occurred_at = ${options.at}::timestamptz where id = ${event.id}`,
      );
    }
    return event.id;
  }

  async function readAll(setup: Setup, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await searchEventsAs(db, caller(setup), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.events.map((event) => event.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  // Another verified domain of the same account, with its own email.
  async function addDomainWithEmail(setup: Setup) {
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: setup.accountId,
        name: `eventother${++counter}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: domain.id,
        contactId: setup.contactId,
        stream: "transactional",
        fromAddress: `hello@${domain.name}`,
        subject: "Example subject",
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { domainId: domain.id, messageId: message.id };
  }

  // A second email from a domain that already has one.
  async function addEmailFrom(setup: Setup, domainId: string) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId,
        contactId: setup.contactId,
        stream: "marketing",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return message.id;
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives only the events of the emails sent from that domain, newest first", async () => {
    const setup = await makeAccount();
    const other = await addDomainWithEmail(setup);
    const second = await addEmailFrom(setup, setup.domainId);
    const a = await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z" });
    await addEvent(setup, { at: "2026-12-21T09:00:00.000000Z", messageId: other.messageId });
    const b = await addEvent(setup, { at: "2026-12-22T09:00:00.000000Z", messageId: second });
    expect(await readAll(setup, 10, { domainId: setup.domainId })).toEqual([b, a]);
  });

  it("gives the events of the other domain when that domain is asked for", async () => {
    const setup = await makeAccount();
    const other = await addDomainWithEmail(setup);
    await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const wanted = await addEvent(setup, {
      at: "2026-12-21T09:00:00.000000Z",
      messageId: other.messageId,
    });
    expect(await readAll(setup, 10, { domainId: other.domainId })).toEqual([wanted]);
  });

  it("gives the same list in the same order across pages", async () => {
    const setup = await makeAccount();
    const other = await addDomainWithEmail(setup);
    const ids: string[] = [];
    for (let day = 10; day <= 15; day++) {
      ids.push(await addEvent(setup, { at: `2026-12-${day}T09:00:00.000000Z` }));
      await addEvent(setup, {
        at: `2026-12-${day}T10:00:00.000000Z`,
        messageId: other.messageId,
      });
    }
    const expected = [...ids].reverse();
    expect(await readAll(setup, 1, { domainId: setup.domainId })).toEqual(expected);
    expect(await readAll(setup, 4, { domainId: setup.domainId })).toEqual(expected);
  });

  it("gives an empty page for a domain with no email", async () => {
    const setup = await makeAccount();
    const [empty] = await db
      .insert(domains)
      .values({
        accountId: setup.accountId,
        name: `eventempty${++counter}.example.com`,
        status: "verified",
      })
      .returning();
    await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z" });
    expect(await readAll(setup, 10, { domainId: empty?.id })).toEqual([]);
  });

  it("gives an empty page for a domain of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    await addEvent(mine, { at: "2026-12-20T09:00:00.000000Z" });
    await addEvent(theirs, { at: "2026-12-20T09:00:00.000000Z" });
    const foreign = await searchEventsAs(db, caller(mine), { domainId: theirs.domainId });
    const missing = await searchEventsAs(db, caller(mine), {
      domainId: `dom_${"A".repeat(24)}`,
    });
    expect(foreign).toEqual({ ok: true, events: [], nextCursor: null });
    expect(missing).toEqual(foreign);
  });

  it("works with the type, the email, the contact and a time range", async () => {
    const setup = await makeAccount();
    const second = await addEmailFrom(setup, setup.domainId);
    await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z", type: "hard_bounce" });
    const wanted = await addEvent(setup, {
      at: "2026-12-21T09:00:00.000000Z",
      type: "delivered",
      messageId: second,
    });
    await addEvent(setup, {
      at: "2026-12-25T09:00:00.000000Z",
      type: "delivered",
      messageId: second,
    });
    expect(
      await readAll(setup, 10, {
        domainId: setup.domainId,
        contactId: setup.contactId,
        type: "delivered",
        messageId: second,
        since: new Date("2026-12-20T00:00:00.000Z"),
        until: new Date("2026-12-23T00:00:00.000Z"),
      }),
    ).toEqual([wanted]);
  });

  it("gives nothing when the domain and the email do not go together", async () => {
    const setup = await makeAccount();
    const other = await addDomainWithEmail(setup);
    await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z", messageId: other.messageId });
    expect(
      await readAll(setup, 10, { domainId: setup.domainId, messageId: other.messageId }),
    ).toEqual([]);
  });

  it("gives all events when no domain is sent", async () => {
    const setup = await makeAccount();
    const other = await addDomainWithEmail(setup);
    const a = await addEvent(setup, { at: "2026-12-20T09:00:00.000000Z" });
    const b = await addEvent(setup, {
      at: "2026-12-21T09:00:00.000000Z",
      messageId: other.messageId,
    });
    expect(await readAll(setup, 10)).toEqual([b, a]);
  });
});
