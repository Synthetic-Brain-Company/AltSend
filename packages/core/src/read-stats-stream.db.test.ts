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

describe("getStatsAs for one stream", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Stats Stream ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `statsstream${++counter}@example.org` })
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
    stream: "transactional" | "marketing" = "transactional",
    domainId?: string,
  ) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: domainId ?? setup.domainId,
        contactId: setup.contactId,
        stream,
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

  it("counts only the emails and the events of the stream that was asked for", async () => {
    const setup = await makeAccount();
    const t1 = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z", "transactional");
    const t2 = await addMessage(setup, "bounced", "2026-12-12T09:00:00Z", "transactional");
    const m1 = await addMessage(setup, "delivered", "2026-12-13T09:00:00Z", "marketing");
    await addEvent(setup, t1, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, t2, "hard_bounce", "2026-12-12T09:01:00Z");
    await addEvent(setup, m1, "delivered", "2026-12-13T09:01:00Z");
    await addEvent(setup, m1, "complaint", "2026-12-13T09:02:00Z");
    const transactional = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      stream: "transactional",
    });
    expect(transactional).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: { total: 2, byStatus: { ...ZERO_STATUS, delivered: 1, bounced: 1 } },
        events: { total: 2, byType: { ...ZERO_TYPE, delivered: 1, hard_bounce: 1 } },
      },
    });
    const marketing = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      stream: "marketing",
    });
    expect(marketing).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: { total: 1, byStatus: { ...ZERO_STATUS, delivered: 1 } },
        events: { total: 2, byType: { ...ZERO_TYPE, delivered: 1, complaint: 1 } },
      },
    });
  });

  it("counts both streams when no stream is sent", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z", "transactional");
    const two = await addMessage(setup, "delivered", "2026-12-12T09:00:00Z", "marketing");
    await addEvent(setup, one, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, two, "delivered", "2026-12-12T09:01:00Z");
    const answer = await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
    expect(answer).toMatchObject({
      ok: true,
      stats: { emails: { total: 2 }, events: { total: 2 } },
    });
  });

  it("works with the domain: both must match", async () => {
    const setup = await makeAccount();
    const other = await addDomain(setup);
    const wanted = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z", "marketing");
    const wrongStream = await addMessage(setup, "bounced", "2026-12-11T10:00:00Z", "transactional");
    const wrongDomain = await addMessage(
      setup,
      "failed",
      "2026-12-11T11:00:00Z",
      "marketing",
      other,
    );
    await addEvent(setup, wanted, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, wrongStream, "hard_bounce", "2026-12-11T10:01:00Z");
    await addEvent(setup, wrongDomain, "complaint", "2026-12-11T11:01:00Z");
    const answer = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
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
    const inside = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z", "marketing");
    const outside = await addMessage(setup, "delivered", "2026-12-25T09:00:00Z", "marketing");
    await addEvent(setup, inside, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, inside, "complaint", "2026-12-26T09:01:00Z");
    await addEvent(setup, outside, "delivered", "2026-12-25T09:01:00Z");
    const answer = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      stream: "marketing",
    });
    expect(answer).toMatchObject({
      ok: true,
      stats: {
        emails: { total: 1 },
        events: { total: 1, byType: { ...ZERO_TYPE, delivered: 1 } },
      },
    });
  });

  it("gives zeros for a stream with no email", async () => {
    const setup = await makeAccount();
    const one = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z", "transactional");
    await addEvent(setup, one, "delivered", "2026-12-11T09:01:00Z");
    const answer = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: UNTIL,
      stream: "marketing",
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

  it("never counts the mail of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const m = await addMessage(mine, "delivered", "2026-12-11T09:00:00Z", "marketing");
    const t = await addMessage(theirs, "delivered", "2026-12-11T09:00:00Z", "marketing");
    await addEvent(mine, m, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(theirs, t, "delivered", "2026-12-11T09:01:00Z");
    const answer = await getStatsAs(db, caller(mine), {
      since: SINCE,
      until: UNTIL,
      stream: "marketing",
    });
    expect(answer).toMatchObject({
      ok: true,
      stats: { emails: { total: 1 }, events: { total: 1 } },
    });
  });

  it("still checks the scope and the window when a stream is sent", async () => {
    const setup = await makeAccount();
    const noScope = await getStatsAs(db, caller(setup, ["domains:read"]), {
      since: SINCE,
      until: UNTIL,
      stream: "marketing",
    });
    expect(noScope).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    const badWindow = await getStatsAs(db, caller(setup), {
      since: UNTIL,
      until: SINCE,
      stream: "marketing",
    });
    expect(badWindow).toMatchObject({ ok: false, error: { code: "invalid_window" } });
  });
});
