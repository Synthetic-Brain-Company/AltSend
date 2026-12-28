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
import { getStatsAs, MAX_STATS_WINDOW_DAYS } from "./read-stats.js";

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

describe("getStatsAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Stats ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `stats${++counter}@example.org` })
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

  async function addMessage(setup: Setup, status: Status, at: string) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: setup.contactId,
        stream: "transactional",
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

  it("gives every status and every type with 0 for an account with no mail", async () => {
    const setup = await makeAccount();
    expect(await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL })).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: { total: 0, byStatus: ZERO_STATUS },
        events: { total: 0, byType: ZERO_TYPE },
      },
    });
  });

  it("counts the emails by where each one stands now, and the events by type", async () => {
    const setup = await makeAccount();
    const delivered1 = await addMessage(setup, "delivered", "2026-12-11T09:00:00Z");
    const delivered2 = await addMessage(setup, "delivered", "2026-12-12T09:00:00Z");
    const bounced = await addMessage(setup, "bounced", "2026-12-13T09:00:00Z");
    await addMessage(setup, "queued", "2026-12-14T09:00:00Z");
    await addMessage(setup, "sent", "2026-12-14T10:00:00Z");
    await addMessage(setup, "complained", "2026-12-15T09:00:00Z");
    await addMessage(setup, "failed", "2026-12-16T09:00:00Z");
    await addEvent(setup, delivered1, "delivered", "2026-12-11T09:01:00Z");
    await addEvent(setup, delivered2, "delivered", "2026-12-12T09:01:00Z");
    await addEvent(setup, bounced, "hard_bounce", "2026-12-13T09:01:00Z");
    await addEvent(setup, bounced, "soft_bounce", "2026-12-13T08:01:00Z");
    await addEvent(setup, bounced, "complaint", "2026-12-13T09:05:00Z");
    await addEvent(setup, bounced, "reject", "2026-12-13T09:06:00Z");
    await addEvent(setup, bounced, "delivery_delay", "2026-12-13T09:07:00Z");

    const result = await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
    expect(result).toEqual({
      ok: true,
      stats: {
        since: SINCE,
        until: UNTIL,
        emails: {
          total: 7,
          byStatus: { queued: 1, sent: 1, delivered: 2, bounced: 1, complained: 1, failed: 1 },
        },
        events: {
          total: 7,
          byType: {
            delivered: 2,
            hard_bounce: 1,
            soft_bounce: 1,
            complaint: 1,
            reject: 1,
            delivery_delay: 1,
          },
        },
      },
    });
  });

  it("counts an email by when we accepted it, and an event by when it happened", async () => {
    const setup = await makeAccount();
    // The email is before the time, and its event is inside the time.
    const early = await addMessage(setup, "delivered", "2026-12-05T09:00:00Z");
    await addEvent(setup, early, "delivered", "2026-12-12T09:00:00Z");
    // The email is inside the time, and its event is after the time.
    const inside = await addMessage(setup, "sent", "2026-12-18T09:00:00Z");
    await addEvent(setup, inside, "delivered", "2026-12-25T09:00:00Z");
    const result = await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
    expect(result.ok && result.stats.emails).toEqual({
      total: 1,
      byStatus: { ...ZERO_STATUS, sent: 1 },
    });
    expect(result.ok && result.stats.events).toEqual({
      total: 1,
      byType: { ...ZERO_TYPE, delivered: 1 },
    });
  });

  it("includes the since time and leaves out the until time, for emails and for events", async () => {
    const setup = await makeAccount();
    const atSince = await addMessage(setup, "delivered", "2026-12-10T00:00:00.000Z");
    await addMessage(setup, "bounced", "2026-12-20T00:00:00.000Z");
    await addMessage(setup, "failed", "2026-12-09T23:59:59.999Z");
    await addEvent(setup, atSince, "delivered", "2026-12-10T00:00:00.000Z");
    await addEvent(setup, atSince, "hard_bounce", "2026-12-20T00:00:00.000Z");
    await addEvent(setup, atSince, "complaint", "2026-12-09T23:59:59.999Z");
    const result = await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
    expect(result.ok && result.stats.emails.byStatus).toEqual({ ...ZERO_STATUS, delivered: 1 });
    expect(result.ok && result.stats.events.byType).toEqual({ ...ZERO_TYPE, delivered: 1 });
  });

  it("never counts the mail of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addMessage(mine, "delivered", "2026-12-12T09:00:00Z");
    await addEvent(mine, own, "delivered", "2026-12-12T09:01:00Z");
    for (let i = 0; i < 3; i++) {
      const other = await addMessage(theirs, "bounced", "2026-12-12T09:00:00Z");
      await addEvent(theirs, other, "hard_bounce", "2026-12-12T09:01:00Z");
    }
    const result = await getStatsAs(db, caller(mine), { since: SINCE, until: UNTIL });
    expect(result.ok && result.stats.emails).toEqual({
      total: 1,
      byStatus: { ...ZERO_STATUS, delivered: 1 },
    });
    expect(result.ok && result.stats.events).toEqual({
      total: 1,
      byType: { ...ZERO_TYPE, delivered: 1 },
    });
  });

  it("gives numbers, not text", async () => {
    const setup = await makeAccount();
    await addMessage(setup, "sent", "2026-12-12T09:00:00Z");
    const result = await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
    expect(result.ok && typeof result.stats.emails.byStatus.sent).toBe("number");
    expect(result.ok && typeof result.stats.emails.total).toBe("number");
  });

  it("refuses a key without the emails:read scope, and counts nothing", async () => {
    const setup = await makeAccount();
    await addMessage(setup, "sent", "2026-12-12T09:00:00Z");
    expect(
      await getStatsAs(db, caller(setup, ["domains:read"]), { since: SINCE, until: UNTIL }),
    ).toEqual({
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    });
  });

  it("checks the scope before the time", async () => {
    const setup = await makeAccount();
    const result = await getStatsAs(db, caller(setup, []), { since: UNTIL, until: SINCE });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([
    ["the since time is after the until time", UNTIL, SINCE],
    ["the two times are the same", SINCE, SINCE],
    ["a time is not a real time", new Date(Number.NaN), UNTIL],
  ])("refuses it when %s, with invalid_window", async (_name, since, until) => {
    const setup = await makeAccount();
    expect(await getStatsAs(db, caller(setup), { since, until })).toMatchObject({
      ok: false,
      error: { code: "invalid_window", field: "since" },
    });
  });

  it("allows a time of exactly the longest length and refuses one a moment longer", async () => {
    const setup = await makeAccount();
    const since = new Date("2026-06-01T00:00:00.000Z");
    const exact = new Date(since.getTime() + MAX_STATS_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const longer = new Date(exact.getTime() + 1);
    expect((await getStatsAs(db, caller(setup), { since, until: exact })).ok).toBe(true);
    expect(await getStatsAs(db, caller(setup), { since, until: longer })).toMatchObject({
      ok: false,
      error: {
        code: "invalid_window",
        message: `The time can be at most ${MAX_STATS_WINDOW_DAYS} days. Ask for a shorter time.`,
        field: "since",
      },
    });
  });

  it("allows a time of one millisecond", async () => {
    const setup = await makeAccount();
    const result = await getStatsAs(db, caller(setup), {
      since: SINCE,
      until: new Date(SINCE.getTime() + 1),
    });
    expect(result.ok).toBe(true);
  });

  it("writes nothing to the activity log", async () => {
    const setup = await makeAccount();
    await addMessage(setup, "sent", "2026-12-12T09:00:00Z");
    await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
    expect(
      await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId)),
    ).toEqual([]);
  });
});
