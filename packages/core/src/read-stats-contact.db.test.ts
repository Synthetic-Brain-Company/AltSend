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
import { getStatsAs } from "./read-stats.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Status = "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
type EventType =
  "delivered" | "hard_bounce" | "soft_bounce" | "complaint" | "reject" | "delivery_delay";

const ZERO_STATUS = { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 };
const ZERO_TYPE = {
  delivered: 0,
  hard_bounce: 0,
  soft_bounce: 0,
  complaint: 0,
  reject: 0,
  delivery_delay: 0,
};

const SINCE = new Date("2026-12-10T00:00:00.000Z");
const UNTIL = new Date("2026-12-20T00:00:00.000Z");

describe("getStatsAs for one contact", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Stats Contact ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `statscontact${++counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id, contactId: contact.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  const caller = (setup: Setup, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes,
  });

  async function addMessage(
    setup: Setup,
    status: Status,
    at: string,
    options: {
      stream?: "transactional" | "marketing";
      domainId?: string;
      contactId?: string;
    } = {},
  ) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: options.domainId ?? setup.domainId,
        contactId: options.contactId ?? setup.contactId,
        stream: options.stream ?? "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    await db.execute(
      sql`update messages set created_at = ${at}::timestamptz where id = ${message.id}`,
    );
    return message.id;
  }

  // Another verified domain of the same account.
  async function addDomain(setup: Setup) {
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: setup.accountId,
        name: `statsother${++counter}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return domain.id;
  }

  // Another contact of the same account.
  async function addContact(setup: Setup) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: `statsother${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    return contact.id;
  }

  async function addEvent(setup: Setup, messageId: string, type: EventType, at: string) {
    await db.insert(emailEvents).values({
      accountId: setup.accountId,
      messageId,
      type,
      sourceEventId: `stats-source-${++counter}`,
      occurredAt: new Date(at),
    });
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

  it("counts only the emails and the events of the contact that was asked for", async () => {
    const setup = await makeAccount();
    const other = await addContact(setup);
    const mine1 = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z");
    const mine2 = await addMessage(setup, "bounced", "2026-12-12T09:00:00Z");
    const theirs = await addMessage(setup, "delivered", "2026-12-13T09:00:00Z", {
      contactId: other,
    });
    await addEvent(setup, mine1, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, mine2, "hard_bounce", "2026-12-12T09:01:00Z");
    await addEvent(setup, theirs, "delivered", "2026-12-13T09:01:00Z");
    await addEvent(setup, theirs, "complaint", "2026-12-13T09:02:00Z");
    const first = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      contactId: setup.contactId,
    });
    expect(first).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: { total: 2, byStatus: { ...ZERO_STATUS, delivered: 1, bounced: 1 } },
        events: { total: 2, byType: { ...ZERO_TYPE, delivered: 1, hard_bounce: 1 } },
      },
    });
    const second = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      contactId: other,
    });
    expect(second).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: { total: 1, byStatus: { ...ZERO_STATUS, delivered: 1 } },
        events: { total: 2, byType: { ...ZERO_TYPE, delivered: 1, complaint: 1 } },
      },
    });
  });

  it("counts every contact when no contact is sent", async () => {
    const setup = await makeAccount();
    const other = await addContact(setup);
    const one = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z");
    const two = await addMessage(setup, "delivered", "2026-12-12T09:00:00Z", { contactId: other });
    await addEvent(setup, one, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, two, "delivered", "2026-12-12T09:01:00Z");
    const answer = await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
    expect(answer).toMatchObject({
      ok: true,
      stats: { emails: { total: 2 }, events: { total: 2 } },
    });
  });

  it("works with the domain and the stream: all three must match", async () => {
    const setup = await makeAccount();
    const otherContact = await addContact(setup);
    const otherDomain = await addDomain(setup);
    const wanted = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z", {
      stream: "marketing",
    });
    const wrongContact = await addMessage(setup, "bounced", "2026-12-11T10:00:00Z", {
      stream: "marketing",
      contactId: otherContact,
    });
    const wrongStream = await addMessage(setup, "failed", "2026-12-11T11:00:00Z");
    const wrongDomain = await addMessage(setup, "sent", "2026-12-11T12:00:00Z", {
      stream: "marketing",
      domainId: otherDomain,
    });
    await addEvent(setup, wanted, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, wrongContact, "hard_bounce", "2026-12-11T10:01:00Z");
    await addEvent(setup, wrongStream, "reject", "2026-12-11T11:01:00Z");
    await addEvent(setup, wrongDomain, "complaint", "2026-12-11T12:01:00Z");
    const answer = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      contactId: setup.contactId,
      domainId: setup.domainId,
      stream: "marketing",
    });
    expect(answer).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: { total: 1, byStatus: { ...ZERO_STATUS, delivered: 1 } },
        events: { total: 1, byType: { ...ZERO_TYPE, delivered: 1 } },
      },
    });
  });

  it("still uses the time: an email or an event outside the window is not counted", async () => {
    const setup = await makeAccount();
    const inside = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z");
    const outside = await addMessage(setup, "delivered", "2026-12-25T09:00:00Z");
    await addEvent(setup, inside, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, inside, "complaint", "2026-12-26T09:01:00Z");
    await addEvent(setup, outside, "delivered", "2026-12-25T09:01:00Z");
    const answer = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      contactId: setup.contactId,
    });
    expect(answer).toMatchObject({
      ok: true,
      stats: {
        emails: { total: 1 },
        events: { total: 1, byType: { ...ZERO_TYPE, delivered: 1 } },
      },
    });
  });

  it("gives zeros for a contact with no email", async () => {
    const setup = await makeAccount();
    const other = await addContact(setup);
    const one = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z");
    await addEvent(setup, one, "delivered", "2026-12-11T09:01:00Z");
    const answer = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      contactId: other,
    });
    expect(answer).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: { total: 0, byStatus: ZERO_STATUS },
        events: { total: 0, byType: ZERO_TYPE },
      },
    });
  });

  it("gives zeros for a contact of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const m = await addMessage(mine, "delivered", "2026-12-11T09:00:00Z");
    const t = await addMessage(theirs, "delivered", "2026-12-11T09:00:00Z");
    await addEvent(mine, m, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(theirs, t, "delivered", "2026-12-11T09:01:00Z");
    const foreign = await getStatsAs(db, caller(mine), {
      since: SINCE,
      until: UNTIL,
      contactId: theirs.contactId,
    });
    const missing = await getStatsAs(db, caller(mine), {
      since: SINCE,
      until: UNTIL,
      contactId: `ctc_${"A".repeat(24)}`,
    });
    expect(foreign).toMatchObject({
      ok: true,
      stats: { emails: { total: 0 }, events: { total: 0 } },
    });
    expect(missing).toEqual(foreign);
  });

  it("still checks the scope and the window when a contact is sent", async () => {
    const setup = await makeAccount();
    const noScope = await getStatsAs(db, caller(setup, ["domains:read"]), {
      since: SINCE,
      until: UNTIL,
      contactId: setup.contactId,
    });
    expect(noScope).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    const badWindow = await getStatsAs(db, caller(setup), {
      since: UNTIL,
      until: SINCE,
      contactId: setup.contactId,
    });
    expect(badWindow).toMatchObject({ ok: false, error: { code: "invalid_window" } });
  });
});
