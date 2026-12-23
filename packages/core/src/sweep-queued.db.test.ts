import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  sql,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverMessage } from "./deliver-message.js";
import { sendTransactional } from "./send-transactional.js";
import { failStuckClaims, findStaleQueuedMessages, markMessagesQueued } from "./sweep-queued.js";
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

  describe("failStuckClaims", () => {
    // These tests use claim times in 2001, so they can only touch the messages they make. Other
    // test files that share this database use the year 2026.
    const CUT = new Date("2001-01-01T12:00:00.000Z");
    const claimedBefore = (ms: number) => new Date(CUT.getTime() - ms);
    const fail = (limit = 100) => failStuckClaims(db, { olderThan: CUT, limit });
    const mineOnly = (list: { accountId: string; messageId: string }[]) =>
      list.filter((entry) => accountIds.includes(entry.accountId));
    // Only the "failed" rows. Saving a message writes its own row, and that is not counted here.
    const logOf = (id: string) =>
      db
        .select()
        .from(activityLogEntries)
        .where(
          and(eq(activityLogEntries.targetId, id), eq(activityLogEntries.action, "message.failed")),
        );

    it("fails an old claim with outcome_unknown, and writes one activity row with IDs only", async () => {
      const id = await make(a, { sendingStartedAt: claimedBefore(40 * MINUTE) });
      const other = await make(b, { sendingStartedAt: claimedBefore(40 * MINUTE) });

      const failed = mineOnly(await fail());

      expect(failed).toContainEqual({ accountId: a, messageId: id });
      expect(failed).toContainEqual({ accountId: b, messageId: other });
      const row = await rowOf(id);
      expect(row).toMatchObject({ status: "failed", failureCode: "outcome_unknown" });
      expect(await logOf(id)).toMatchObject([
        {
          accountId: a,
          actorType: "system",
          actorId: null,
          action: "message.failed",
          targetType: "message",
          targetId: id,
        },
      ]);
      // The other account's message is logged under its own account.
      expect((await logOf(other))[0]?.accountId).toBe(b);
    });

    it("leaves a claim that is newer than the cutoff, and one exactly at it", async () => {
      const recent = await make(a, { sendingStartedAt: claimedBefore(-5 * MINUTE) });
      const equal = await make(a, { sendingStartedAt: CUT });
      const justOlder = await make(a, { sendingStartedAt: new Date(CUT.getTime() - 1) });
      const ids = mineOnly(await fail()).map((entry) => entry.messageId);
      expect(ids).toContain(justOlder);
      expect(ids).not.toContain(recent);
      expect(ids).not.toContain(equal);
      expect((await rowOf(recent))?.status).toBe("queued");
      expect((await rowOf(equal))?.status).toBe("queued");
      expect(await logOf(recent)).toEqual([]);
    });

    it("leaves a message nobody claimed, however old it is", async () => {
      const unclaimed = await make(a, { createdAt: claimedBefore(500 * MINUTE) });
      const ids = mineOnly(await fail()).map((entry) => entry.messageId);
      expect(ids).not.toContain(unclaimed);
      expect((await rowOf(unclaimed))?.status).toBe("queued");
    });

    it("leaves a message that is no longer queued, and does not lower its status", async () => {
      const sent = await make(a, { status: "sent", sendingStartedAt: claimedBefore(40 * MINUTE) });
      const delivered = await make(a, {
        status: "delivered",
        sendingStartedAt: claimedBefore(40 * MINUTE),
      });
      const failedBefore = await make(a, {
        status: "failed",
        failureCode: "ses_rejected",
        sendingStartedAt: claimedBefore(40 * MINUTE),
      });
      const ids = mineOnly(await fail()).map((entry) => entry.messageId);
      for (const id of [sent, delivered, failedBefore]) {
        expect(ids).not.toContain(id);
        expect(await logOf(id)).toEqual([]);
      }
      expect((await rowOf(sent))?.status).toBe("sent");
      expect((await rowOf(delivered))?.status).toBe("delivered");
      expect(await rowOf(failedBefore)).toMatchObject({
        status: "failed",
        failureCode: "ses_rejected",
      });
    });

    it("leaves marketing messages", async () => {
      const marketing = await make(a, {
        stream: "marketing",
        sendingStartedAt: claimedBefore(40 * MINUTE),
      });
      const ids = mineOnly(await fail()).map((entry) => entry.messageId);
      expect(ids).not.toContain(marketing);
      expect((await rowOf(marketing))?.status).toBe("queued");
    });

    it("takes the oldest claims first, up to the limit, and the rest on the next call", async () => {
      const newest = await make(a, { sendingStartedAt: claimedBefore(100 * MINUTE) });
      const oldest = await make(a, { sendingStartedAt: claimedBefore(300 * MINUTE) });
      const middle = await make(a, { sendingStartedAt: claimedBefore(200 * MINUTE) });
      const first = mineOnly(await fail(2)).map((entry) => entry.messageId);
      expect(first).toEqual([oldest, middle]);
      expect((await rowOf(newest))?.status).toBe("queued");
      const second = mineOnly(await fail(100)).map((entry) => entry.messageId);
      expect(second).toEqual([newest]);
    });

    it("fails each message once: a second call finds nothing and writes nothing", async () => {
      const id = await make(a, { sendingStartedAt: claimedBefore(40 * MINUTE) });
      expect(mineOnly(await fail()).map((entry) => entry.messageId)).toContain(id);
      expect(mineOnly(await fail())).toEqual([]);
      expect(await logOf(id)).toHaveLength(1);
    });

    it("fails each message once when two sweeps run at the same time", async () => {
      const ids = [
        await make(a, { sendingStartedAt: claimedBefore(40 * MINUTE) }),
        await make(a, { sendingStartedAt: claimedBefore(41 * MINUTE) }),
        await make(a, { sendingStartedAt: claimedBefore(42 * MINUTE) }),
      ];
      const [one, two] = await Promise.all([fail(), fail()]);
      const together = [...mineOnly(one ?? []), ...mineOnly(two ?? [])].map(
        (entry) => entry.messageId,
      );
      expect(together.filter((id) => ids.includes(id)).sort()).toEqual([...ids].sort());
      for (const id of ids) expect(await logOf(id)).toHaveLength(1);
    });

    it("does not lower a message that a worker marks sent while the sweep is running", async () => {
      // The race: the sweep reads its list, then the worker finishes and saves "sent", then the
      // sweep writes. A second connection plays the worker. It changes the message and holds
      // the change open, so the sweep's write has to wait. When the worker saves, the sweep must
      // see the new status and leave the message alone.
      const id = await make(a, { sendingStartedAt: claimedBefore(40 * MINUTE) });
      const worker = createDb(connectionString);
      const watcher = createDb(connectionString);
      try {
        let pending: ReturnType<typeof fail> | undefined;
        await worker.db.transaction(async (tx) => {
          await tx.update(messages).set({ status: "sent" }).where(eq(messages.id, id));
          pending = fail();
          // Wait until a connection is waiting for a lock. That is the sweep's write.
          const started = Date.now();
          for (;;) {
            const rows = await watcher.db.execute(
              sql`select 1 from pg_stat_activity where wait_event_type = 'Lock'`,
            );
            if (rows.length > 0) break;
            if (Date.now() - started > 10_000) throw new Error("The sweep did not wait.");
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        });
        const failed = mineOnly((await pending) ?? []);
        expect(failed.map((entry) => entry.messageId)).not.toContain(id);
        expect((await rowOf(id))?.status).toBe("sent");
        expect(await logOf(id)).toEqual([]);
      } finally {
        await worker.close();
        await watcher.close();
      }
    });

    it("does nothing, and writes nothing, when no claim is stuck", async () => {
      expect(mineOnly(await fail())).toEqual([]);
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
      "refuses the limit %s",
      async (limit) => {
        await expect(fail(limit)).rejects.toThrow("The limit must be a whole number above 0.");
      },
    );

    it("keeps the SES ID when a slow worker finishes after the sweep failed its message", async () => {
      // The worker claimed the message and is still waiting for SES. The sweep runs in that
      // time and fails the message. SES then answers "sent". The status stays failed (it moves
      // only from queued), but the SES ID is saved, so a delivery event can still match it.
      const id = await make(a);
      const claimTime = claimedBefore(60 * MINUTE);
      const result = await deliverMessage(
        db,
        {
          now: () => claimTime,
          loadBody: async () => ({ text: "Hello from the sweep test." }),
          takeSlot: async () => ({ allowed: true }),
          send: async () => {
            await fail();
            return { ok: true, sesMessageId: "ses-example-slow" };
          },
        },
        { pausedRetryAfterMs: 60_000, sesRetryAfterMs: 5_000 },
        { accountId: a, messageId: id },
      );
      expect(result).toEqual({ outcome: "sent", sesMessageId: "ses-example-slow" });
      expect(await rowOf(id)).toMatchObject({
        status: "failed",
        failureCode: "outcome_unknown",
        sesMessageId: "ses-example-slow",
      });
    });
  });
});
