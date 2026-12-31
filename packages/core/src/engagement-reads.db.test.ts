import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getMessageAs } from "./get-message.js";
import { getStatsAs } from "./read-stats.js";
import { searchEventsAs } from "./search-events.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

// Where opens and clicks show, and where they do not (D-136). An open or a click is not news from
// SES. It shows in the event search, with a flag for a likely program. It is not in the numbers of
// `GET /v1/stats`, and not in the list of events of one email.
describe("opens and clicks in the reads", () => {
  const { db, close } = createDb(connectionString);
  let accountId = "";
  let otherAccountId = "";
  let messageId = "";
  let otherMessageId = "";

  const caller = (id = accountId): KeyCaller => ({
    kind: "key",
    accountId: id,
    keyId: "key_example",
    scopes: ["emails:read"],
  });

  let counter = 0;

  async function addMessage(account: string) {
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account, email: `reads${++counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: account,
        domainId: domain.id,
        contactId: contact.id,
        stream: "marketing",
        fromAddress: "news@verified.example.com",
        subject: "Example subject",
        status: "delivered",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return message.id;
  }

  const addEvent = (
    account: string,
    message: string,
    type: "delivered" | "opened" | "clicked",
    likelyMachine: boolean,
    at: string,
  ) =>
    db
      .insert(emailEvents)
      .values({
        accountId: account,
        messageId: message,
        type,
        likelyMachine,
        sourceEventId: `reads-${++counter}`,
        occurredAt: new Date(at),
      })
      .returning({ id: emailEvents.id })
      .then((rows) => rows[0]?.id ?? "");

  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Reads A" }, { name: "Example Reads B" }])
      .returning();
    accountId = rows[0]?.id ?? "";
    otherAccountId = rows[1]?.id ?? "";
    messageId = await addMessage(accountId);
    otherMessageId = await addMessage(otherAccountId);
    ids.delivered = await addEvent(
      accountId,
      messageId,
      "delivered",
      false,
      "2026-12-22T09:00:00Z",
    );
    ids.person = await addEvent(accountId, messageId, "opened", false, "2026-12-22T10:00:00Z");
    ids.machine = await addEvent(accountId, messageId, "opened", true, "2026-12-22T11:00:00Z");
    ids.click = await addEvent(accountId, messageId, "clicked", false, "2026-12-22T12:00:00Z");
    ids.foreign = await addEvent(
      otherAccountId,
      otherMessageId,
      "opened",
      false,
      "2026-12-22T10:30:00Z",
    );
  });

  afterAll(async () => {
    for (const id of [accountId, otherAccountId]) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const search = async (extra: object = {}) => {
    const result = await searchEventsAs(db, caller(), extra);
    if (!result.ok) throw new Error(`The search failed: ${result.error.code}`);
    return result.events;
  };

  describe("event search", () => {
    it("lists opens and clicks with the likelyMachine flag, newest first", async () => {
      const events = await search();
      expect(events.map((e) => [e.type, e.likelyMachine])).toEqual([
        ["clicked", false],
        ["opened", true],
        ["opened", false],
        ["delivered", false],
      ]);
    });

    it("filters by the type opened or clicked", async () => {
      expect((await search({ type: "opened" })).map((e) => e.id)).toEqual([
        ids.machine,
        ids.person,
      ]);
      expect((await search({ type: "clicked" })).map((e) => e.id)).toEqual([ids.click]);
    });

    it("keeps only likely machine events with likelyMachine true", async () => {
      expect((await search({ likelyMachine: true })).map((e) => e.id)).toEqual([ids.machine]);
    });

    it("does not filter when likelyMachine is not given, and keeps only people with false", async () => {
      expect(await search({})).toHaveLength(4);
      expect((await search({ likelyMachine: false })).map((e) => e.id)).toEqual([
        ids.click,
        ids.person,
        ids.delivered,
      ]);
    });

    it("never shows an event of another account", async () => {
      const all = (await search()).map((e) => e.id);
      expect(all).not.toContain(ids.foreign);
      const theirs = await searchEventsAs(db, caller(otherAccountId), { type: "opened" });
      expect(theirs.ok && theirs.events.map((e) => e.id)).toEqual([ids.foreign]);
    });

    it("gives no address, user agent or network in an event", async () => {
      const text = JSON.stringify(await search());
      expect(text).not.toContain("@example.org");
      expect(Object.keys((await search())[0] ?? {}).sort()).toEqual([
        "id",
        "likelyMachine",
        "messageId",
        "occurredAt",
        "type",
      ]);
    });
  });

  describe("stats", () => {
    const window = {
      since: new Date("2026-12-01T00:00:00Z"),
      until: new Date("2026-12-31T00:00:00Z"),
    };

    it("counts only what SES told us, never an open or a click", async () => {
      const result = await getStatsAs(db, caller(), window);
      if (!result.ok) throw new Error("The stats failed.");
      expect(result.stats.events.total).toBe(1);
      expect(result.stats.events.byType.delivered).toBe(1);
      expect(Object.keys(result.stats.events.byType).sort()).toEqual([
        "complaint",
        "delivered",
        "delivery_delay",
        "hard_bounce",
        "reject",
        "soft_bounce",
      ]);
    });

    it("leaves opens and clicks out of the day and stream counts too", async () => {
      const result = await getStatsAs(db, caller(), {
        ...window,
        interval: "day",
        groupBy: "stream",
      });
      if (!result.ok) throw new Error("The stats failed.");
      const days = result.stats.days ?? [];
      expect(days.reduce((sum, day) => sum + day.events.total, 0)).toBe(1);
      const byStream = result.stats.byStream;
      expect(
        (byStream?.marketing.events.total ?? 0) + (byStream?.transactional.events.total ?? 0),
      ).toBe(1);
    });
  });

  describe("the events of one email", () => {
    it("lists only what SES told us", async () => {
      const result = await getMessageAs(db, caller(), { messageId });
      if (!result.ok) throw new Error("The read failed.");
      expect(result.message.events.map((e) => e.type)).toEqual(["delivered"]);
    });
  });
});
