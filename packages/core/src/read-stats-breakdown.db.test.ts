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
import { getStatsAs, MAX_STATS_WINDOW_DAYS, type StatsCounts } from "./read-stats.js";

// Stats by day and by stream (D-121). Needs a migrated Postgres. Run `pnpm db:migrate:local`, then
// `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Status = "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
type EventType =
  "delivered" | "hard_bounce" | "soft_bounce" | "complaint" | "reject" | "delivery_delay";
type Stream = "transactional" | "marketing";

const ZERO_STATUS = { queued: 0, sent: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 };
const ZERO_TYPE = {
  delivered: 0,
  hard_bounce: 0,
  soft_bounce: 0,
  complaint: 0,
  reject: 0,
  delivery_delay: 0,
};
const none = (): StatsCounts => ({
  emails: { total: 0, byStatus: { ...ZERO_STATUS } },
  events: { total: 0, byType: { ...ZERO_TYPE } },
});
const counts = (
  statuses: Partial<typeof ZERO_STATUS>,
  types: Partial<typeof ZERO_TYPE> = {},
): StatsCounts => ({
  emails: {
    total: Object.values(statuses).reduce((a, b) => a + b, 0),
    byStatus: { ...ZERO_STATUS, ...statuses },
  },
  events: {
    total: Object.values(types).reduce((a, b) => a + b, 0),
    byType: { ...ZERO_TYPE, ...types },
  },
});

const SINCE = new Date("2026-12-10T00:00:00.000Z");
const UNTIL = new Date("2026-12-13T00:00:00.000Z");

describe("getStatsAs by day and by stream", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Stats Breakdown ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `breakdown${++counter}@example.org` })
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

  async function addMessage(setup: Setup, status: Status, at: string, stream: Stream) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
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

  async function addEvent(setup: Setup, messageId: string, type: EventType, at: string) {
    await db.insert(emailEvents).values({
      accountId: setup.accountId,
      messageId,
      type,
      sourceEventId: `breakdown-source-${++counter}`,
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

  describe("interval day", () => {
    it("gives one entry for each UTC day of the time, oldest first, with zeros for a day with no mail", async () => {
      const setup = await makeAccount();
      const a = await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "transactional");
      await addMessage(setup, "bounced", "2026-12-10T23:59:59Z", "transactional");
      await addMessage(setup, "failed", "2026-12-12T00:00:00Z", "marketing");
      await addEvent(setup, a, "delivered", "2026-12-10T09:00:30Z");
      await addEvent(setup, a, "delivery_delay", "2026-12-11T01:00:00Z");

      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        interval: "day",
      });
      expect(result.ok && result.stats.days).toEqual([
        { day: "2026-12-10", ...counts({ delivered: 1, bounced: 1 }, { delivered: 1 }) },
        { day: "2026-12-11", ...counts({}, { delivery_delay: 1 }) },
        { day: "2026-12-12", ...counts({ failed: 1 }) },
      ]);
    });

    it("adds up to the numbers of the whole time", async () => {
      const setup = await makeAccount();
      const ids: string[] = [];
      for (const at of [
        "2026-12-10T01:00:00Z",
        "2026-12-10T22:00:00Z",
        "2026-12-11T05:00:00Z",
        "2026-12-12T12:00:00Z",
        "2026-12-12T23:00:00Z",
      ]) {
        ids.push(await addMessage(setup, "delivered", at, "transactional"));
      }
      await addEvent(setup, ids[0] ?? "", "delivered", "2026-12-10T01:01:00Z");
      await addEvent(setup, ids[2] ?? "", "delivered", "2026-12-11T05:01:00Z");
      await addEvent(setup, ids[4] ?? "", "complaint", "2026-12-12T23:30:00Z");

      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        interval: "day",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const days = result.stats.days ?? [];
      expect(days.reduce((sum, day) => sum + day.emails.total, 0)).toBe(result.stats.emails.total);
      expect(days.reduce((sum, day) => sum + day.events.total, 0)).toBe(result.stats.events.total);
      expect(result.stats.emails.total).toBe(5);
      expect(result.stats.events.total).toBe(3);
    });

    it("cuts a time that does not start at midnight: only the part inside the time counts", async () => {
      const setup = await makeAccount();
      await addMessage(setup, "delivered", "2026-12-10T05:00:00Z", "transactional"); // before
      await addMessage(setup, "delivered", "2026-12-10T12:00:00Z", "transactional"); // in
      await addMessage(setup, "delivered", "2026-12-11T11:59:59Z", "transactional"); // in
      await addMessage(setup, "delivered", "2026-12-11T12:00:00Z", "transactional"); // not in

      const result = await getStatsAs(db, caller(setup), {
        since: new Date("2026-12-10T12:00:00Z"),
        until: new Date("2026-12-11T12:00:00Z"),
        interval: "day",
      });
      expect(result.ok && result.stats.days).toEqual([
        { day: "2026-12-10", ...counts({ delivered: 1 }) },
        { day: "2026-12-11", ...counts({ delivered: 1 }) },
      ]);
      expect(result.ok && result.stats.emails.total).toBe(2);
    });

    it("has the day of an end time that falls on midnight only once", async () => {
      const setup = await makeAccount();
      const result = await getStatsAs(db, caller(setup), {
        since: new Date("2026-12-10T00:00:00Z"),
        until: new Date("2026-12-11T00:00:00Z"),
        interval: "day",
      });
      expect(result.ok && result.stats.days?.map((day) => day.day)).toEqual(["2026-12-10"]);
      const shorter = await getStatsAs(db, caller(setup), {
        since: new Date("2026-12-10T23:00:00Z"),
        until: new Date("2026-12-11T00:00:01Z"),
        interval: "day",
      });
      expect(shorter.ok && shorter.stats.days?.map((day) => day.day)).toEqual([
        "2026-12-10",
        "2026-12-11",
      ]);
    });

    it("names the days in UTC, at the day change, and across a month and a year", async () => {
      const setup = await makeAccount();
      await addMessage(setup, "delivered", "2026-12-31T23:59:59Z", "transactional");
      await addMessage(setup, "delivered", "2027-01-01T00:00:00Z", "transactional");
      const result = await getStatsAs(db, caller(setup), {
        since: new Date("2026-12-31T00:00:00Z"),
        until: new Date("2027-01-02T00:00:00Z"),
        interval: "day",
      });
      expect(result.ok && result.stats.days).toEqual([
        { day: "2026-12-31", ...counts({ delivered: 1 }) },
        { day: "2027-01-01", ...counts({ delivered: 1 }) },
      ]);
    });

    it("gives 93 days at most for the longest time, all with zeros when there is no mail", async () => {
      const setup = await makeAccount();
      const since = new Date("2026-09-01T10:00:00Z");
      const until = new Date(since.getTime() + MAX_STATS_WINDOW_DAYS * 24 * 60 * 60 * 1000);
      const result = await getStatsAs(db, caller(setup), { since, until, interval: "day" });
      expect(result.ok && result.stats.days).toHaveLength(MAX_STATS_WINDOW_DAYS + 1);
      expect(result.ok && result.stats.days?.every((day) => day.emails.total === 0)).toBe(true);
    });

    it("keeps the other filters: only the emails that match are in each day", async () => {
      const setup = await makeAccount();
      await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "transactional");
      await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "marketing");
      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        interval: "day",
        stream: "marketing",
      });
      expect(result.ok && result.stats.days?.[0]).toEqual({
        day: "2026-12-10",
        ...counts({ delivered: 1 }),
      });
      expect(result.ok && result.stats.emails.total).toBe(1);
    });

    it("keeps the events of another account out of each day", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const other = await addMessage(theirs, "delivered", "2026-12-10T09:00:00Z", "transactional");
      await addEvent(theirs, other, "complaint", "2026-12-10T09:30:00Z");
      const result = await getStatsAs(db, caller(mine), {
        since: SINCE,
        until: UNTIL,
        interval: "day",
      });
      expect(result.ok && result.stats.days?.every((day) => day.emails.total === 0)).toBe(true);
      expect(result.ok && result.stats.days?.every((day) => day.events.total === 0)).toBe(true);
    });

    it("has no days field when no interval is asked", async () => {
      const setup = await makeAccount();
      const result = await getStatsAs(db, caller(setup), { since: SINCE, until: UNTIL });
      expect(result.ok && Object.keys(result.stats).sort()).toEqual([
        "emails",
        "events",
        "since",
        "until",
      ]);
    });
  });

  describe("groupBy stream", () => {
    it("counts each stream on its own, with both streams always there", async () => {
      const setup = await makeAccount();
      const t = await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "transactional");
      await addMessage(setup, "bounced", "2026-12-11T09:00:00Z", "transactional");
      const m = await addMessage(setup, "complained", "2026-12-11T10:00:00Z", "marketing");
      await addEvent(setup, t, "delivered", "2026-12-10T09:01:00Z");
      await addEvent(setup, m, "complaint", "2026-12-11T10:05:00Z");
      await addEvent(setup, m, "delivered", "2026-12-11T10:01:00Z");

      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        groupBy: "stream",
      });
      expect(result.ok && result.stats.byStream).toEqual({
        transactional: counts({ delivered: 1, bounced: 1 }, { delivered: 1 }),
        marketing: counts({ complained: 1 }, { complaint: 1, delivered: 1 }),
      });
    });

    it("adds up to the numbers of the whole time", async () => {
      const setup = await makeAccount();
      const t = await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "transactional");
      const m = await addMessage(setup, "delivered", "2026-12-10T10:00:00Z", "marketing");
      await addEvent(setup, t, "delivered", "2026-12-10T09:01:00Z");
      await addEvent(setup, m, "delivered", "2026-12-10T10:01:00Z");
      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        groupBy: "stream",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const streams = Object.values(result.stats.byStream ?? {});
      expect(streams.reduce((sum, one) => sum + one.emails.total, 0)).toBe(
        result.stats.emails.total,
      );
      expect(streams.reduce((sum, one) => sum + one.events.total, 0)).toBe(
        result.stats.events.total,
      );
    });

    it("gives zeros for both streams when there is no mail", async () => {
      const setup = await makeAccount();
      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        groupBy: "stream",
      });
      expect(result.ok && result.stats.byStream).toEqual({
        transactional: none(),
        marketing: none(),
      });
    });

    it("with the stream filter, the other stream is zeros", async () => {
      const setup = await makeAccount();
      await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "transactional");
      await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "marketing");
      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        groupBy: "stream",
        stream: "transactional",
      });
      expect(result.ok && result.stats.byStream).toEqual({
        transactional: counts({ delivered: 1 }),
        marketing: none(),
      });
    });

    it("keeps the events of another account out of each stream", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const other = await addMessage(theirs, "delivered", "2026-12-10T09:00:00Z", "marketing");
      await addEvent(theirs, other, "complaint", "2026-12-10T09:30:00Z");
      const result = await getStatsAs(db, caller(mine), {
        since: SINCE,
        until: UNTIL,
        groupBy: "stream",
      });
      expect(result.ok && result.stats.byStream).toEqual({
        transactional: none(),
        marketing: none(),
      });
    });

    it("works with the day interval at the same time", async () => {
      const setup = await makeAccount();
      await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "marketing");
      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        groupBy: "stream",
        interval: "day",
      });
      expect(result.ok && result.stats.days).toHaveLength(3);
      expect(result.ok && result.stats.byStream?.marketing.emails.total).toBe(1);
    });

    it("has no byStream field when no groupBy is asked", async () => {
      const setup = await makeAccount();
      const result = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        interval: "day",
      });
      expect(result.ok && "byStream" in result.stats).toBe(false);
    });
  });

  describe("the same rules as before", () => {
    it("still needs the scope, and a real time", async () => {
      const setup = await makeAccount();
      const noScope = await getStatsAs(db, caller(setup, ["emails:send"]), {
        since: SINCE,
        until: UNTIL,
        interval: "day",
        groupBy: "stream",
      });
      expect(noScope).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      const empty = await getStatsAs(db, caller(setup), {
        since: UNTIL,
        until: SINCE,
        interval: "day",
      });
      expect(empty).toMatchObject({ ok: false, error: { code: "invalid_window" } });
      const long = await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: new Date(SINCE.getTime() + (MAX_STATS_WINDOW_DAYS * 24 * 60 * 60 + 1) * 1000),
        interval: "day",
      });
      expect(long).toMatchObject({ ok: false, error: { code: "invalid_window" } });
    });

    it("changes nothing and writes nothing to the log", async () => {
      const setup = await makeAccount();
      await addMessage(setup, "delivered", "2026-12-10T09:00:00Z", "marketing");
      const before = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId));
      await getStatsAs(db, caller(setup), {
        since: SINCE,
        until: UNTIL,
        interval: "day",
        groupBy: "stream",
      });
      const after = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId));
      expect(after.length).toBe(before.length);
    });
  });
});
