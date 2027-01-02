import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  senderIdentities,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type CheckAutoPauseConfig, checkAutoPause } from "./check-auto-pause.js";
import { recordEmailEvent } from "./record-email-event.js";

// The bounce rule for one broadcast (D-151, D-016 item 6). Each broadcast is a send, and the worst
// one decides. Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const now = new Date("2026-12-22T12:00:00Z");
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const days = (n: number) => new Date(now.getTime() - n * DAY_MS);
const hours = (n: number) => new Date(now.getTime() - n * HOUR_MS);
// 4% per send, and at least 5 emails behind a bounce rate. A high complaint limit keeps the
// complaint rule out of the way.
const small: CheckAutoPauseConfig = {
  maxBounceRatePerSend: 0.04,
  maxComplaintRate: 0.9,
  minSample: 5,
  minBounceSample: 5,
  bounceWindow: 20,
};

describe("checkAutoPause: the marketing bounce rule per send", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let eventCounter = 0;
  let contactCounter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Broadcast Bounce ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: "news@verified.example.com",
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id, senderId: sender.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  // One broadcast row for each account and label. The same label gives the same broadcast again.
  const broadcastIds = new Map<string, string>();
  async function broadcastOf(setup: Setup, label: string) {
    const key = `${setup.accountId}/${label}`;
    const known = broadcastIds.get(key);
    if (known) return known;
    const [row] = await db
      .insert(broadcasts)
      .values({
        accountId: setup.accountId,
        name: label,
        senderId: setup.senderId,
        subject: "Example subject",
        bodyText: "Hello. Here is the news.",
        status: "sending",
      })
      .returning({ id: broadcasts.id });
    if (!row) throw new Error("Setup failed.");
    broadcastIds.set(key, row.id);
    return row.id;
  }

  // The emails of one broadcast. Each one goes to its own contact, because a broadcast sends one
  // email to each contact. Returns the message IDs.
  async function addBroadcast(
    setup: Setup,
    label: string,
    howMany: number,
    options: {
      stream?: "transactional" | "marketing";
      status?: "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
      sentAt?: Date | null;
    } = {},
  ) {
    const broadcastId = await broadcastOf(setup, label);
    const contactRows = await db
      .insert(contacts)
      .values(
        Array.from({ length: howMany }, () => ({
          accountId: setup.accountId,
          email: `reader${++contactCounter}@example.org`,
        })),
      )
      .returning({ id: contacts.id });
    const rows = await db
      .insert(messages)
      .values(
        contactRows.map((contact) => ({
          accountId: setup.accountId,
          domainId: setup.domainId,
          contactId: contact.id,
          stream: options.stream ?? ("marketing" as const),
          broadcastId,
          fromAddress: "hello@verified.example.com",
          subject: "Example subject",
          status: options.status ?? ("sent" as const),
          sentAt: options.sentAt === undefined ? days(1) : options.sentAt,
          createdAt: days(1),
        })),
      )
      .returning({ id: messages.id });
    return rows.map((row) => row.id);
  }

  const record = (
    setup: Setup,
    messageId: string,
    type: "hard_bounce" | "soft_bounce" | "complaint" = "hard_bounce",
  ) =>
    recordEmailEvent(db, {
      accountId: setup.accountId,
      messageId,
      type,
      sourceEventId: `broadcast-bounce-${++eventCounter}`,
      occurredAt: days(1),
    });
  const bounceFirst = async (setup: Setup, ids: string[], howMany: number) => {
    for (const id of ids.slice(0, howMany)) await record(setup, id);
  };

  const check = (
    setup: Setup,
    stream: "transactional" | "marketing" = "marketing",
    config = small,
  ) => checkAutoPause(db, config, { accountId: setup.accountId, stream, now });
  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));

  describe("the rate", () => {
    it("pauses the marketing stream when one broadcast bounces too much", async () => {
      const setup = await makeAccount();
      const ids = await addBroadcast(setup, "bct_example_bad", 20);
      await bounceFirst(setup, ids, 5);
      const result = await check(setup);
      expect(result).toMatchObject({
        decision: { pause: true, reasons: ["bounce_rate"], bounceRate: 0.25 },
        bounceWindow: { emails: 20, hardBounces: 5 },
      });
      expect(result.pause).toMatchObject({ alreadyPaused: false });
      const pauses = await pausesOf(setup.accountId);
      expect(pauses).toHaveLength(1);
      expect(pauses[0]).toMatchObject({ stream: "marketing", reason: "bounce_rate" });
    });

    it("pauses at exactly 4% and not below it", async () => {
      const at = await makeAccount();
      // 1 of 25 is exactly 4%.
      await bounceFirst(at, await addBroadcast(at, "bct_example_at", 25), 1);
      expect((await check(at)).decision.pause).toBe(true);

      const below = await makeAccount();
      // 1 of 26 is 3.8%.
      await bounceFirst(below, await addBroadcast(below, "bct_example_below", 26), 1);
      const result = await check(below);
      expect(result.decision.pause).toBe(false);
      expect(result.bounceWindow).toEqual({ emails: 26, hardBounces: 1 });
      expect(await pausesOf(below.accountId)).toHaveLength(0);
    });

    it("does not pause when the broadcast has too few emails, whatever its rate", async () => {
      const setup = await makeAccount();
      const ids = await addBroadcast(setup, "bct_example_small", 4);
      await bounceFirst(setup, ids, 4);
      const result = await check(setup);
      // 4 of 4 is 100%, but the minimum is 5.
      expect(result).toMatchObject({
        decision: { pause: false, bounceRate: 1 },
        bounceWindow: { emails: 4, hardBounces: 4 },
      });
      expect(await pausesOf(setup.accountId)).toHaveLength(0);
    });

    it("pauses at the minimum itself", async () => {
      const setup = await makeAccount();
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_five", 5), 1);
      expect((await check(setup)).decision.pause).toBe(true);
    });

    it("counts only hard bounces", async () => {
      const setup = await makeAccount();
      const ids = await addBroadcast(setup, "bct_example_soft", 20);
      for (const id of ids) await record(setup, id, "soft_bounce");
      const result = await check(setup);
      expect(result).toMatchObject({
        decision: { pause: false },
        bounceWindow: { emails: 20, hardBounces: 0 },
      });
    });

    it("counts one email once, even when SES sends its bounce twice", async () => {
      const setup = await makeAccount();
      const ids = await addBroadcast(setup, "bct_example_twice", 26);
      await record(setup, ids[0] ?? "");
      await record(setup, ids[0] ?? "");
      const result = await check(setup);
      // 1 bounced email of 26 is 3.8%. Counting the event twice would give 7.7% and a pause.
      expect(result).toMatchObject({
        decision: { pause: false },
        bounceWindow: { emails: 26, hardBounces: 1 },
      });
    });

    it("does nothing when there is no broadcast mail", async () => {
      const setup = await makeAccount();
      const result = await check(setup);
      expect(result).toMatchObject({
        decision: { pause: false, bounceRate: null },
        pause: null,
        bounceWindow: null,
      });
    });
  });

  describe("each broadcast is a send of its own", () => {
    it("is not hidden by a big clean broadcast", async () => {
      const setup = await makeAccount();
      await addBroadcast(setup, "bct_example_clean", 200);
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_dirty", 10), 5);
      // All together that is 5 of 210, 2.4%. The dirty broadcast alone is 50%.
      const result = await check(setup);
      expect(result.decision.pause).toBe(true);
      expect(result.bounceWindow).toEqual({ emails: 10, hardBounces: 5 });
    });

    it("judges a broadcast that has a few bounces on its own emails", async () => {
      const setup = await makeAccount();
      const a = await addBroadcast(setup, "bct_example_a", 100);
      const b = await addBroadcast(setup, "bct_example_b", 100);
      await bounceFirst(setup, a, 3);
      await bounceFirst(setup, b, 3);
      // 3% each. Neither reaches 4%.
      expect((await check(setup)).decision.pause).toBe(false);
    });

    it("gives the worst broadcast, not the biggest one, when both have enough emails", async () => {
      const setup = await makeAccount();
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_big", 100), 3);
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_worse", 10), 2);
      const result = await check(setup);
      expect(result.bounceWindow).toEqual({ emails: 10, hardBounces: 2 });
      expect(result.decision.pause).toBe(true);
    });

    it("does not let a broadcast with too few emails hide one with enough", async () => {
      const setup = await makeAccount();
      // 3 of 3 bounced is 100%, but 3 is below the minimum, so it must not be the one judged.
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_tiny", 3), 3);
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_enough", 25), 1);
      const result = await check(setup);
      expect(result.bounceWindow).toEqual({ emails: 25, hardBounces: 1 });
      expect(result.decision).toMatchObject({ pause: true, bounceRate: 0.04 });
    });

    it("gives the biggest broadcast when none has enough emails", async () => {
      const setup = await makeAccount();
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_two", 2), 2);
      await addBroadcast(setup, "bct_example_four", 4);
      const result = await check(setup);
      expect(result.bounceWindow).toEqual({ emails: 4, hardBounces: 0 });
      expect(result.decision.pause).toBe(false);
    });

    it("gives the one with more bounces when two small broadcasts have the same size", async () => {
      // Both orders of making the broadcasts, so the answer cannot depend on the order of the rows.
      for (const order of [
        ["bct_example_clean_first", 0, "bct_example_dirty_second", 2],
        ["bct_example_dirty_first", 2, "bct_example_clean_second", 0],
      ] as const) {
        const setup = await makeAccount();
        await bounceFirst(setup, await addBroadcast(setup, order[0], 4), order[1]);
        await bounceFirst(setup, await addBroadcast(setup, order[2], 4), order[3]);
        expect((await check(setup)).bounceWindow).toEqual({ emails: 4, hardBounces: 2 });
      }
    });

    it("judges a broadcast of exactly the minimum size as one with enough emails", async () => {
      // 5 emails is the minimum. With 1 bounce that is 20%. A bigger clean broadcast must not win.
      for (const order of [
        ["bct_example_min_first", 5, 1, "bct_example_big_second", 6],
        ["bct_example_big_first", 6, 0, "bct_example_min_second", 5],
      ] as const) {
        const setup = await makeAccount();
        if (order[1] === 5) {
          await bounceFirst(setup, await addBroadcast(setup, order[0], 5), 1);
          await addBroadcast(setup, order[3], 6);
        } else {
          await addBroadcast(setup, order[0], 6);
          await bounceFirst(setup, await addBroadcast(setup, order[3], 5), 1);
        }
        const result = await check(setup);
        expect(result.bounceWindow).toEqual({ emails: 5, hardBounces: 1 });
        expect(result.decision.pause).toBe(true);
      }
    });

    it("gives the bigger broadcast when two have the same rate", async () => {
      const setup = await makeAccount();
      // Both are exactly 4%.
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_rate_small", 25), 1);
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_rate_large", 50), 2);
      expect((await check(setup)).bounceWindow).toEqual({ emails: 50, hardBounces: 2 });
    });

    it("gives the same answer when two broadcasts are equal", async () => {
      const setup = await makeAccount();
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_tie_1", 25), 1);
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_tie_2", 25), 1);
      const first = await check(setup);
      const second = await check(setup);
      expect(first.bounceWindow).toEqual({ emails: 25, hardBounces: 1 });
      expect(second.bounceWindow).toEqual(first.bounceWindow);
    });

    it("judges the higher rate when two broadcasts have the same size", async () => {
      const setup = await makeAccount();
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_low", 50), 1);
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_high", 50), 3);
      expect((await check(setup)).bounceWindow).toEqual({ emails: 50, hardBounces: 3 });
    });
  });

  describe("which mail counts", () => {
    it("counts only mail that SES took", async () => {
      const setup = await makeAccount();
      // 20 emails that SES took. And 20 that it did not take (10 queued and 10 failed).
      await addBroadcast(setup, "bct_example_mixed", 20);
      await addBroadcast(setup, "bct_example_mixed", 10, { status: "queued", sentAt: null });
      await addBroadcast(setup, "bct_example_mixed", 10, { status: "failed" });
      const result = await check(setup);
      expect(result.decision.pause).toBe(false);
      expect(result.bounceWindow).toEqual({ emails: 20, hardBounces: 0 });
    });

    it("does not count an email that has no time of sending", async () => {
      const setup = await makeAccount();
      const ids = await addBroadcast(setup, "bct_example_nosent", 10, { sentAt: null });
      await bounceFirst(setup, ids, 10);
      const result = await check(setup);
      expect(result).toMatchObject({ decision: { pause: false }, bounceWindow: null });
    });

    it("does not count mail from more than 30 days ago", async () => {
      const setup = await makeAccount();
      const ids = await addBroadcast(setup, "bct_example_old", 10, { sentAt: days(31) });
      await bounceFirst(setup, ids, 10);
      expect(await check(setup)).toMatchObject({
        decision: { pause: false },
        bounceWindow: null,
      });
    });

    it("looks back 30 days even when the last lift was longer ago than that", async () => {
      const setup = await makeAccount();
      await db.insert(streamPauses).values({
        accountId: setup.accountId,
        stream: "marketing",
        reason: "bounce_rate",
        createdAt: days(41),
        liftedAt: days(40),
      });
      // 35 days ago is after the lift but outside the 30 days, so it does not count.
      const old = await addBroadcast(setup, "bct_example_lift_old", 10, { sentAt: days(35) });
      await bounceFirst(setup, old, 10);
      expect(await check(setup)).toMatchObject({ decision: { pause: false }, bounceWindow: null });
      // 29 days ago is inside both, so it counts.
      const recent = await addBroadcast(setup, "bct_example_lift_new", 10, { sentAt: days(29) });
      await bounceFirst(setup, recent, 2);
      expect((await check(setup)).bounceWindow).toEqual({ emails: 10, hardBounces: 2 });
    });

    it("counts mail from just inside the 30 days", async () => {
      const setup = await makeAccount();
      const ids = await addBroadcast(setup, "bct_example_edge", 10, { sentAt: days(29) });
      await bounceFirst(setup, ids, 10);
      expect((await check(setup)).decision.pause).toBe(true);
    });

    it("does not judge marketing mail that belongs to no broadcast", async () => {
      const setup = await makeAccount();
      const [contact] = await db
        .insert(contacts)
        .values({ accountId: setup.accountId, email: `loose${++contactCounter}@example.org` })
        .returning();
      const rows = await db
        .insert(messages)
        .values(
          Array.from({ length: 10 }, () => ({
            accountId: setup.accountId,
            domainId: setup.domainId,
            contactId: contact?.id ?? "",
            stream: "marketing" as const,
            fromAddress: "hello@verified.example.com",
            subject: "Example subject",
            status: "sent" as const,
            sentAt: days(1),
            createdAt: days(1),
          })),
        )
        .returning({ id: messages.id });
      for (const row of rows) await record(setup, row.id);
      expect(await check(setup)).toMatchObject({
        decision: { pause: false },
        bounceWindow: null,
      });
    });

    it("does not count the bounces of another account", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      await addBroadcast(mine, "bct_example_shared", 20);
      await bounceFirst(theirs, await addBroadcast(theirs, "bct_example_shared", 20), 10);
      const result = await check(mine);
      expect(result.decision.pause).toBe(false);
      expect(result.bounceWindow).toEqual({ emails: 20, hardBounces: 0 });
      expect(await pausesOf(mine.accountId)).toHaveLength(0);
    });
  });

  describe("after a lift (D-052)", () => {
    const lift = (setup: Setup, liftedAt: Date) =>
      db.insert(streamPauses).values({
        accountId: setup.accountId,
        stream: "marketing",
        reason: "bounce_rate",
        createdAt: new Date(liftedAt.getTime() - HOUR_MS),
        liftedAt,
      });

    it("does not count the mail that SES took before the lift", async () => {
      const setup = await makeAccount();
      const before = await addBroadcast(setup, "bct_example_lift", 10, { sentAt: hours(10) });
      await bounceFirst(setup, before, 10);
      await lift(setup, hours(5));
      const result = await check(setup);
      expect(result).toMatchObject({ decision: { pause: false }, bounceWindow: null });
      expect((await pausesOf(setup.accountId)).filter((row) => row.liftedAt === null)).toHaveLength(
        0,
      );
    });

    it("counts the mail that SES took after the lift", async () => {
      const setup = await makeAccount();
      await lift(setup, hours(5));
      const after = await addBroadcast(setup, "bct_example_after", 10, { sentAt: hours(2) });
      await bounceFirst(setup, after, 2);
      expect((await check(setup)).decision.pause).toBe(true);
    });

    it("counts a broadcast that began before the lift only for its mail after the lift", async () => {
      const setup = await makeAccount();
      // One broadcast. 10 emails before the lift (all bounced) and 30 after (none bounced).
      await bounceFirst(
        setup,
        await addBroadcast(setup, "bct_example_split", 10, { sentAt: hours(10) }),
        10,
      );
      await addBroadcast(setup, "bct_example_split", 30, { sentAt: hours(2) });
      await lift(setup, hours(5));
      const result = await check(setup);
      expect(result.bounceWindow).toEqual({ emails: 30, hardBounces: 0 });
      expect(result.decision.pause).toBe(false);
    });
  });

  describe("the streams stay apart", () => {
    it("never pauses the transactional stream because of a bad broadcast", async () => {
      const setup = await makeAccount();
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_apart", 20), 10);
      const marketing = await check(setup, "marketing");
      expect(marketing.decision.pause).toBe(true);
      const transactional = await check(setup, "transactional");
      expect(transactional.decision.pause).toBe(false);
      // The transactional check looks at its own mail only, and there is none.
      expect(transactional.bounceWindow).toEqual({ emails: 0, hardBounces: 0 });
      const pauses = await pausesOf(setup.accountId);
      expect(pauses.map((row) => row.stream)).toEqual(["marketing"]);
    });

    it("does not count transactional mail in a broadcast check", async () => {
      const setup = await makeAccount();
      // Transactional mail with a broadcast ID would be a bug in the data. It still must not count.
      const odd = await addBroadcast(setup, "bct_example_odd", 20, { stream: "transactional" });
      await bounceFirst(setup, odd, 20);
      const marketing = await check(setup, "marketing");
      expect(marketing).toMatchObject({ decision: { pause: false }, bounceWindow: null });
    });

    it("keeps the transactional check as it was", async () => {
      const setup = await makeAccount();
      // 20 transactional emails with no broadcast, 2 of them bounced: 10%.
      const [contact] = await db
        .insert(contacts)
        .values({ accountId: setup.accountId, email: `tx${++contactCounter}@example.org` })
        .returning();
      const rows = await db
        .insert(messages)
        .values(
          Array.from({ length: 20 }, () => ({
            accountId: setup.accountId,
            domainId: setup.domainId,
            contactId: contact?.id ?? "",
            stream: "transactional" as const,
            fromAddress: "hello@verified.example.com",
            subject: "Example subject",
            status: "sent" as const,
            sentAt: days(1),
            createdAt: days(1),
          })),
        )
        .returning({ id: messages.id });
      await bounceFirst(
        setup,
        rows.map((row) => row.id),
        2,
      );
      const result = await check(setup, "transactional");
      expect(result).toMatchObject({
        decision: { pause: true, reasons: ["bounce_rate"] },
        bounceWindow: { emails: 20, hardBounces: 2 },
      });
    });
  });

  describe("safe to run again", () => {
    it("finds the first pause on a second run", async () => {
      const setup = await makeAccount();
      await bounceFirst(setup, await addBroadcast(setup, "bct_example_again", 20), 5);
      const first = await check(setup);
      const second = await check(setup);
      expect(first.pause).toMatchObject({ alreadyPaused: false });
      expect(second.pause).toMatchObject({ alreadyPaused: true });
      expect(second.pause?.pauseId).toBe(first.pause?.pauseId);
      expect(await pausesOf(setup.accountId)).toHaveLength(1);
    });

    it("rejects a minimum of 0 as it always did", async () => {
      const setup = await makeAccount();
      await expect(check(setup, "marketing", { ...small, minSample: 0 })).rejects.toThrow();
    });
  });
});
