import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  inArray,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listMessagesAs } from "./list-messages.js";
import { getStatsAs } from "./read-stats.js";
import { searchEventsAs } from "./search-events.js";

// The `broadcastId` filter of the email list, the event search and the stats (D-110). Needs a
// migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

// The emails are from 1 June 2026 and the events from 2 June 2026. The stats window has a longest
// length, so the window is short.
const SINCE = new Date("2026-05-31T00:00:00.000Z");
const UNTIL = new Date("2026-06-05T00:00:00.000Z");
const run = Math.random().toString(36).slice(2, 8);
type Status = "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";

describe("the broadcastId filter (D-110)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function setup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Broadcast Filter ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `bf${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const caller: KeyCaller = {
      kind: "key",
      accountId: account.id,
      keyId: "key_example",
      scopes: ["emails:read"],
    };
    return { accountId: account.id, domain, sender, caller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function addBroadcast(s: Setup) {
    const [row] = await db
      .insert(broadcasts)
      .values({
        accountId: s.accountId,
        name: "December news",
        senderId: s.sender.id,
        subject: "News",
        bodyText: "Hello.",
        status: "sending",
      })
      .returning({ id: broadcasts.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  async function addMessage(
    s: Setup,
    options: { broadcastId?: string; status?: Status; stream?: "transactional" | "marketing" } = {},
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: s.accountId, email: `bf${++counter}-${run}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId: contact.id,
        stream:
          options.stream ?? (options.broadcastId === undefined ? "transactional" : "marketing"),
        fromAddress: s.sender.fromEmail,
        subject: "News",
        status: options.status ?? "sent",
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
        ...(options.broadcastId === undefined ? {} : { broadcastId: options.broadcastId }),
      })
      .returning({ id: messages.id });
    if (!message) throw new Error("Setup failed.");
    return message.id;
  }

  async function addEvent(
    s: Setup,
    messageId: string,
    type: "delivered" | "hard_bounce" | "complaint" = "delivered",
  ) {
    const [event] = await db
      .insert(emailEvents)
      .values({
        accountId: s.accountId,
        messageId,
        type,
        sourceEventId: `bf-source-${run}-${++counter}`,
        occurredAt: new Date("2026-06-02T00:00:00.000Z"),
      })
      .returning({ id: emailEvents.id });
    if (!event) throw new Error("Setup failed.");
    return event.id;
  }

  afterAll(async () => {
    await db.delete(emailEvents).where(inArray(emailEvents.accountId, accountIds));
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  describe("listMessagesAs", () => {
    it("gives only the emails of that broadcast", async () => {
      const s = await setup();
      const first = await addBroadcast(s);
      const second = await addBroadcast(s);
      const a = await addMessage(s, { broadcastId: first });
      const b = await addMessage(s, { broadcastId: first, status: "failed" });
      await addMessage(s, { broadcastId: second });
      await addMessage(s);
      const result = await listMessagesAs(db, s.caller, { broadcastId: first });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.messages.map((m) => m.id).sort()).toEqual([a, b].sort());
    });

    it("works with the status and the failure code", async () => {
      const s = await setup();
      const id = await addBroadcast(s);
      await addMessage(s, { broadcastId: id, status: "delivered" });
      const failed = await addMessage(s, { broadcastId: id, status: "failed" });
      await db
        .update(messages)
        .set({ failureCode: "recipient_suppressed" })
        .where(eq(messages.id, failed));
      await addMessage(s, { status: "failed" });
      const byStatus = await listMessagesAs(db, s.caller, { broadcastId: id, status: "failed" });
      expect(byStatus.ok && byStatus.messages.map((m) => m.id)).toEqual([failed]);
      const byCode = await listMessagesAs(db, s.caller, {
        broadcastId: id,
        failureCode: "recipient_suppressed",
      });
      expect(byCode.ok && byCode.messages.map((m) => m.id)).toEqual([failed]);
      const noCode = await listMessagesAs(db, s.caller, {
        broadcastId: id,
        failureCode: "other_code",
      });
      expect(noCode.ok && noCode.messages).toEqual([]);
    });

    it("pages through the emails of one broadcast", async () => {
      const s = await setup();
      const id = await addBroadcast(s);
      for (let i = 0; i < 3; i++) await addMessage(s, { broadcastId: id });
      await addMessage(s);
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const result = await listMessagesAs(db, s.caller, {
          broadcastId: id,
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The list failed.");
        seen.push(...result.messages.map((m) => m.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(seen).toHaveLength(3);
      expect(new Set(seen).size).toBe(3);
    });

    it("gives nothing for a broadcast of another account, and for one that does not exist", async () => {
      const mine = await setup();
      const theirs = await setup();
      const theirBroadcast = await addBroadcast(theirs);
      await addMessage(theirs, { broadcastId: theirBroadcast });
      await addMessage(mine);
      const other = await listMessagesAs(db, mine.caller, { broadcastId: theirBroadcast });
      expect(other.ok && other.messages).toEqual([]);
      const unknown = await listMessagesAs(db, mine.caller, {
        broadcastId: `bct_${"z".repeat(24)}`,
      });
      expect(unknown.ok && unknown.messages).toEqual([]);
    });

    it("still needs the emails:read scope", async () => {
      const s = await setup();
      const result = await listMessagesAs(
        db,
        { ...s.caller, scopes: ["broadcasts:read"] },
        { broadcastId: `bct_${"a".repeat(24)}` },
      );
      expect(!result.ok && result.error.code).toBe("missing_scope");
    });
  });

  describe("searchEventsAs", () => {
    it("gives only the events of the emails of that broadcast", async () => {
      const s = await setup();
      const first = await addBroadcast(s);
      const second = await addBroadcast(s);
      const inFirst = await addMessage(s, { broadcastId: first });
      const inSecond = await addMessage(s, { broadcastId: second });
      const plain = await addMessage(s);
      const wanted = await addEvent(s, inFirst, "hard_bounce");
      await addEvent(s, inSecond);
      await addEvent(s, plain);
      const result = await searchEventsAs(db, s.caller, { broadcastId: first });
      expect(result.ok && result.events.map((e) => e.id)).toEqual([wanted]);
    });

    it("works with the type", async () => {
      const s = await setup();
      const id = await addBroadcast(s);
      const one = await addMessage(s, { broadcastId: id });
      const two = await addMessage(s, { broadcastId: id });
      await addEvent(s, one, "delivered");
      const bounce = await addEvent(s, two, "hard_bounce");
      const result = await searchEventsAs(db, s.caller, { broadcastId: id, type: "hard_bounce" });
      expect(result.ok && result.events.map((e) => e.id)).toEqual([bounce]);
    });

    it("gives nothing for a broadcast of another account", async () => {
      const mine = await setup();
      const theirs = await setup();
      const theirBroadcast = await addBroadcast(theirs);
      const message = await addMessage(theirs, { broadcastId: theirBroadcast });
      await addEvent(theirs, message);
      const result = await searchEventsAs(db, mine.caller, { broadcastId: theirBroadcast });
      expect(result.ok && result.events).toEqual([]);
    });
  });

  describe("getStatsAs", () => {
    it("counts only the emails and the events of that broadcast", async () => {
      const s = await setup();
      const first = await addBroadcast(s);
      const second = await addBroadcast(s);
      const a = await addMessage(s, { broadcastId: first, status: "delivered" });
      await addMessage(s, { broadcastId: first, status: "failed" });
      const c = await addMessage(s, { broadcastId: second, status: "bounced" });
      await addMessage(s, { status: "sent" });
      await addEvent(s, a, "delivered");
      await addEvent(s, c, "hard_bounce");
      const result = await getStatsAs(db, s.caller, {
        since: SINCE,
        until: UNTIL,
        broadcastId: first,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.stats.emails.total).toBe(2);
      expect(result.stats.emails.byStatus).toMatchObject({ delivered: 1, failed: 1, bounced: 0 });
      expect(result.stats.events.total).toBe(1);
      expect(result.stats.events.byType).toMatchObject({ delivered: 1, hard_bounce: 0 });
    });

    it("works with the other filters", async () => {
      const s = await setup();
      const id = await addBroadcast(s);
      await addMessage(s, { broadcastId: id });
      const result = await getStatsAs(db, s.caller, {
        since: SINCE,
        until: UNTIL,
        broadcastId: id,
        stream: "transactional",
      });
      expect(result.ok && result.stats.emails.total).toBe(0);
      const marketing = await getStatsAs(db, s.caller, {
        since: SINCE,
        until: UNTIL,
        broadcastId: id,
        stream: "marketing",
      });
      expect(marketing.ok && marketing.stats.emails.total).toBe(1);
    });

    it("counts 0 for a broadcast of another account", async () => {
      const mine = await setup();
      const theirs = await setup();
      const theirBroadcast = await addBroadcast(theirs);
      const message = await addMessage(theirs, { broadcastId: theirBroadcast });
      await addEvent(theirs, message);
      const result = await getStatsAs(db, mine.caller, {
        since: SINCE,
        until: UNTIL,
        broadcastId: theirBroadcast,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.stats.emails.total).toBe(0);
      expect(result.stats.events.total).toBe(0);
    });

    it("counts all emails when no broadcast is asked for", async () => {
      const s = await setup();
      const id = await addBroadcast(s);
      await addMessage(s, { broadcastId: id });
      await addMessage(s);
      const result = await getStatsAs(db, s.caller, { since: SINCE, until: UNTIL });
      expect(result.ok && result.stats.emails.total).toBe(2);
    });
  });
});
