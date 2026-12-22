import {
  accounts,
  activityLogEntries,
  and,
  consents,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordEmailEvent } from "./record-email-event.js";
import { sendTransactional } from "./send-transactional.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const actor = { type: "system" as const };
const when = new Date("2026-12-22T06:00:00Z");

describe("recordEmailEvent", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Events A" }, { name: "Example Events B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await db.insert(domains).values([
      { accountId: a, name: "verified.example.com", status: "verified" },
      { accountId: b, name: "verified.example.com", status: "verified" },
    ]);
  });

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  // Makes one queued message to a new address, the way a real send does.
  async function makeMessage(accountId = a) {
    const address = `recipient${++counter}@example.org`;
    const sent = await sendTransactional(
      db,
      {
        accountId,
        actor,
        from: "hello@verified.example.com",
        to: address,
        subject: "Example subject",
        text: "Example body.",
      },
      { bodies: makeMemoryBodyStore() },
    );
    if (!sent.ok) throw new Error("Setup failed.");
    return { messageId: sent.messageId, address };
  }
  const key = () => `ses-event-${++counter}`;
  const statusOf = async (messageId: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
    return row?.status;
  };
  const suppressionFor = async (accountId: string, address: string) => {
    const rows = await db
      .select()
      .from(suppressions)
      .where(and(eq(suppressions.accountId, accountId), eq(suppressions.email, address)));
    return rows;
  };
  const eventsFor = (messageId: string) =>
    db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId));
  // Only the entries this function writes. The send itself already logged message.queued.
  const logFor = async (messageId: string) =>
    (
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.targetId, messageId))
    ).filter((entry) => entry.action.startsWith("email."));
  const record = (
    messageId: string,
    type: "delivered" | "hard_bounce" | "soft_bounce" | "complaint",
    sourceEventId = key(),
    accountId = a,
  ) => recordEmailEvent(db, { accountId, messageId, type, sourceEventId, occurredAt: when });

  describe("delivered", () => {
    it("saves the event, moves the status up and logs it", async () => {
      const { messageId } = await makeMessage();
      const result = await record(messageId, "delivered");
      expect(result.ok && result.duplicate).toBe(false);
      expect(result.ok && result.eventId).toMatch(/^evt_[0-9A-Za-z]{24}$/);
      expect(await statusOf(messageId)).toBe("delivered");
      const events = await eventsFor(messageId);
      expect(events).toHaveLength(1);
      expect(events[0]?.occurredAt.toISOString()).toBe(when.toISOString());
      const log = await logFor(messageId);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        accountId: a,
        actorType: "system",
        action: "email.delivered",
        targetType: "message",
      });
    });

    it("suppresses nobody", async () => {
      const { messageId, address } = await makeMessage();
      await record(messageId, "delivered");
      expect(await suppressionFor(a, address)).toHaveLength(0);
    });
  });

  describe("hard bounce", () => {
    it("suppresses the address at once and marks the message bounced", async () => {
      const { messageId, address } = await makeMessage();
      const result = await record(messageId, "hard_bounce");
      expect(result.ok).toBe(true);
      expect(await statusOf(messageId)).toBe("bounced");
      const rows = await suppressionFor(a, address);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.reason).toBe("bounce");
    });

    it("then refuses a new transactional send to that address", async () => {
      const { messageId, address } = await makeMessage();
      await record(messageId, "hard_bounce");
      const again = await sendTransactional(
        db,
        {
          accountId: a,
          actor,
          from: "hello@verified.example.com",
          to: address,
          subject: "Example subject",
          text: "Example body.",
        },
        { bodies: makeMemoryBodyStore() },
      );
      expect(again).toMatchObject({ ok: false, error: { code: "recipient_suppressed" } });
    });
  });

  describe("complaint", () => {
    it("suppresses the address with the reason complaint and marks the message complained", async () => {
      const { messageId, address } = await makeMessage();
      await record(messageId, "complaint");
      expect(await statusOf(messageId)).toBe("complained");
      const rows = await suppressionFor(a, address);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.reason).toBe("complaint");
    });
  });

  describe("soft bounce", () => {
    it("saves the event but does not suppress and leaves the status alone", async () => {
      const { messageId, address } = await makeMessage();
      const result = await record(messageId, "soft_bounce");
      expect(result.ok).toBe(true);
      expect(await eventsFor(messageId)).toHaveLength(1);
      expect(await statusOf(messageId)).toBe("queued");
      expect(await suppressionFor(a, address)).toHaveLength(0);
    });
  });

  describe("repeats and late events", () => {
    it("saves the same event once, and says it was a repeat", async () => {
      const { messageId } = await makeMessage();
      const sourceEventId = key();
      const first = await record(messageId, "delivered", sourceEventId);
      const second = await record(messageId, "delivered", sourceEventId);
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(first.duplicate).toBe(false);
      expect(second.duplicate).toBe(true);
      expect(second.eventId).toBe(first.eventId);
      expect(await eventsFor(messageId)).toHaveLength(1);
      expect(await logFor(messageId)).toHaveLength(1);
    });

    it("saves one event and one suppression when five copies arrive at once", async () => {
      const { messageId, address } = await makeMessage();
      const sourceEventId = key();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => record(messageId, "hard_bounce", sourceEventId)),
      );
      for (const result of results) expect(result.ok).toBe(true);
      expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
      expect(await eventsFor(messageId)).toHaveLength(1);
      expect(await suppressionFor(a, address)).toHaveLength(1);
      expect(await statusOf(messageId)).toBe("bounced");
    });

    it("finishes the suppression when a repeat comes after a cut-off first try", async () => {
      const { messageId, address } = await makeMessage();
      const sourceEventId = key();
      await record(messageId, "hard_bounce", sourceEventId);
      // Pretend the first try died after saving the event but before the suppression stuck.
      await db
        .delete(suppressions)
        .where(and(eq(suppressions.accountId, a), eq(suppressions.email, address)));
      const repeat = await record(messageId, "hard_bounce", sourceEventId);
      expect(repeat.ok && repeat.duplicate).toBe(true);
      expect(await suppressionFor(a, address)).toHaveLength(1);
    });

    it("does not let a late delivered undo a bounce", async () => {
      const { messageId } = await makeMessage();
      await record(messageId, "hard_bounce");
      await record(messageId, "delivered");
      expect(await statusOf(messageId)).toBe("bounced");
      expect(await eventsFor(messageId)).toHaveLength(2);
    });

    it("lets a complaint override a bounce, and nothing override a complaint", async () => {
      const { messageId } = await makeMessage();
      await record(messageId, "hard_bounce");
      await record(messageId, "complaint");
      expect(await statusOf(messageId)).toBe("complained");
      await record(messageId, "hard_bounce");
      await record(messageId, "delivered");
      expect(await statusOf(messageId)).toBe("complained");
    });

    it("keeps the first suppression reason when a complaint follows a bounce", async () => {
      const { messageId, address } = await makeMessage();
      await record(messageId, "hard_bounce");
      await record(messageId, "complaint");
      const rows = await suppressionFor(a, address);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.reason).toBe("bounce");
    });
  });

  describe("accounts", () => {
    it("treats another account's message as not found and changes nothing", async () => {
      const mine = await makeMessage(a);
      const result = await record(mine.messageId, "hard_bounce", key(), b);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "message_not_found", field: "messageId" },
      });
      expect(await eventsFor(mine.messageId)).toHaveLength(0);
      expect(await statusOf(mine.messageId)).toBe("queued");
      expect(await suppressionFor(a, mine.address)).toHaveLength(0);
      expect(await suppressionFor(b, mine.address)).toHaveLength(0);
    });

    it("allows the same source key in two accounts", async () => {
      const one = await makeMessage(a);
      const two = await makeMessage(b);
      const sourceEventId = key();
      const first = await record(one.messageId, "delivered", sourceEventId, a);
      const second = await record(two.messageId, "delivered", sourceEventId, b);
      expect(first.ok && !first.duplicate).toBe(true);
      expect(second.ok && !second.duplicate).toBe(true);
    });

    it("suppresses only in the account that had the message", async () => {
      const mine = await makeMessage(a);
      await record(mine.messageId, "complaint");
      expect(await suppressionFor(b, mine.address)).toHaveLength(0);
    });
  });

  describe("bad input", () => {
    it("refuses an unknown message ID", async () => {
      const result = await record("msg_doesnotexist000000000000", "delivered");
      expect(result).toMatchObject({ ok: false, error: { code: "message_not_found" } });
    });

    it("refuses a blank key, a long key and a bad time, and saves nothing", async () => {
      const { messageId } = await makeMessage();
      const blank = await record(messageId, "delivered", "   ");
      expect(blank).toMatchObject({
        ok: false,
        error: { code: "invalid_event", field: "sourceEventId" },
      });
      const long = await record(messageId, "delivered", "k".repeat(201));
      expect(long).toMatchObject({ ok: false, error: { code: "invalid_event" } });
      const badTime = await recordEmailEvent(db, {
        accountId: a,
        messageId,
        type: "delivered",
        sourceEventId: key(),
        occurredAt: new Date("not a date"),
      });
      expect(badTime).toMatchObject({
        ok: false,
        error: { code: "invalid_event", field: "occurredAt" },
      });
      expect(await eventsFor(messageId)).toHaveLength(0);
    });
  });

  it("never puts an address in the activity log or the event row", async () => {
    const { messageId, address } = await makeMessage();
    await record(messageId, "hard_bounce");
    const text = JSON.stringify([...(await logFor(messageId)), ...(await eventsFor(messageId))]);
    expect(text).not.toContain(address);
    const suppressionLogs = JSON.stringify(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, a)),
    );
    expect(suppressionLogs).not.toContain(address);
  });
});
