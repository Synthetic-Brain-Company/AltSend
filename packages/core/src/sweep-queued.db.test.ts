import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  messages,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sendTransactional } from "./send-transactional.js";
import { findStaleQueuedMessages, markMessagesQueued } from "./sweep-queued.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MINUTE = 60_000;
// One fixed "now" for every test, so the tests do not depend on the clock.
const NOW = new Date("2026-12-23T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("the sweep functions", () => {
  const { db, close } = createDb(connectionString);
  const memory = makeMemoryBodyStore();
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  // Saves a message through the real send function, then sets its times.
  const make = async (
    accountId: string,
    changes: Partial<typeof messages.$inferInsert> = {},
  ): Promise<string> => {
    const result = await sendTransactional(
      db,
      {
        accountId,
        actor: { type: "system" },
        from: accountId === a ? "hello@verified.example.com" : "hello@other.example.com",
        to: `person${++counter}@example.org`,
        subject: "Example subject",
        text: "Hello from the sweep test.",
      },
      { bodies: memory },
    );
    if (!result.ok) throw new Error("Setup failed.");
    await db
      .update(messages)
      .set({ createdAt: ago(60 * MINUTE), ...changes })
      .where(eq(messages.id, result.messageId));
    return result.messageId;
  };
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    return row;
  };
  const stale = (limit = 100, minutes = 15) =>
    findStaleQueuedMessages(db, { olderThan: ago(minutes * MINUTE), limit });
  // Only the messages that this test file made, so other test files cannot change the answer.
  const mine = async (limit = 100, minutes = 15) =>
    (await stale(limit, minutes)).filter((entry) => accountIds.includes(entry.accountId));

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Sweep A" }, { name: "Example Sweep B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await db.insert(domains).values([
      { accountId: a, name: "verified.example.com", status: "verified" },
      { accountId: b, name: "other.example.com", status: "verified" },
    ]);
  });

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("findStaleQueuedMessages", () => {
    it("returns an old queued message with the account that owns it", async () => {
      const id = await make(a);
      const other = await make(b);
      const found = await mine();
      expect(found).toContainEqual({ accountId: a, messageId: id });
      expect(found).toContainEqual({ accountId: b, messageId: other });
    });

    it("leaves out a message that is newer than the cutoff, and a cutoff exactly equal", async () => {
      const fresh = await make(a, { createdAt: ago(5 * MINUTE) });
      const equal = await make(a, { createdAt: ago(15 * MINUTE) });
      const justOlder = await make(a, { createdAt: new Date(ago(15 * MINUTE).getTime() - 1) });
      const ids = (await mine()).map((entry) => entry.messageId);
      expect(ids).not.toContain(fresh);
      expect(ids).not.toContain(equal);
      expect(ids).toContain(justOlder);
    });

    it("leaves out a message that was put on the queue recently, even if it was saved long ago", async () => {
      const stamped = await make(a, { lastQueuedAt: ago(5 * MINUTE) });
      const stampedAtCutoff = await make(a, { lastQueuedAt: ago(15 * MINUTE) });
      const oldStamp = await make(a, { lastQueuedAt: ago(30 * MINUTE) });
      const ids = (await mine()).map((entry) => entry.messageId);
      expect(ids).not.toContain(stamped);
      expect(ids).not.toContain(stampedAtCutoff);
      expect(ids).toContain(oldStamp);
    });

    it("leaves out a claimed message, and a message that is no longer queued", async () => {
      const claimed = await make(a, { sendingStartedAt: ago(40 * MINUTE) });
      const sent = await make(a, { status: "sent" });
      const failed = await make(a, { status: "failed" });
      const delivered = await make(a, { status: "delivered" });
      const ids = (await mine()).map((entry) => entry.messageId);
      for (const id of [claimed, sent, failed, delivered]) expect(ids).not.toContain(id);
    });

    it("leaves out marketing messages", async () => {
      const marketing = await make(a, { stream: "marketing" });
      expect((await mine()).map((entry) => entry.messageId)).not.toContain(marketing);
    });

    it("returns the oldest first, and no more than the limit", async () => {
      const newest = await make(a, { createdAt: ago(20 * MINUTE) });
      const oldest = await make(a, { createdAt: ago(300 * MINUTE) });
      const middle = await make(a, { createdAt: ago(120 * MINUTE) });
      const all = await mine(1000);
      const order = all.map((entry) => entry.messageId);
      expect(order.indexOf(oldest)).toBeLessThan(order.indexOf(middle));
      expect(order.indexOf(middle)).toBeLessThan(order.indexOf(newest));
      const two = await stale(2);
      expect(two).toHaveLength(2);
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
      "refuses the limit %s",
      async (limit) => {
        await expect(stale(limit)).rejects.toThrow("The limit must be a whole number above 0.");
      },
    );
  });

  describe("markMessagesQueued", () => {
    it("stamps the messages, and then the sweep no longer finds them", async () => {
      const one = await make(a);
      const two = await make(b);
      const untouched = await make(a);
      await markMessagesQueued(
        db,
        [
          { accountId: a, messageId: one },
          { accountId: b, messageId: two },
        ],
        NOW,
      );
      expect((await rowOf(one))?.lastQueuedAt).toEqual(NOW);
      expect((await rowOf(two))?.lastQueuedAt).toEqual(NOW);
      expect((await rowOf(untouched))?.lastQueuedAt).toBeNull();
      const ids = (await mine()).map((entry) => entry.messageId);
      expect(ids).not.toContain(one);
      expect(ids).not.toContain(two);
      expect(ids).toContain(untouched);
    });

    it("does nothing for an empty list", async () => {
      await expect(markMessagesQueued(db, [], NOW)).resolves.toBeUndefined();
    });

    it("leaves a message alone when it is named with another account's ID", async () => {
      const id = await make(a);
      await markMessagesQueued(db, [{ accountId: b, messageId: id }], NOW);
      expect((await rowOf(id))?.lastQueuedAt).toBeNull();
    });

    it("leaves a message that is no longer queued alone", async () => {
      const sent = await make(a, { status: "sent" });
      await markMessagesQueued(db, [{ accountId: a, messageId: sent }], NOW);
      expect((await rowOf(sent))?.lastQueuedAt).toBeNull();
    });

    it("keeps a stamp from going back in time into the sweep's reach for a held message", async () => {
      // A held message is stamped again and again. Each stamp moves it out of the sweep's reach.
      const id = await make(a, { lastQueuedAt: ago(30 * MINUTE) });
      expect((await mine()).map((entry) => entry.messageId)).toContain(id);
      await markMessagesQueued(db, [{ accountId: a, messageId: id }], ago(1 * MINUTE));
      expect((await mine()).map((entry) => entry.messageId)).not.toContain(id);
    });
  });
});
