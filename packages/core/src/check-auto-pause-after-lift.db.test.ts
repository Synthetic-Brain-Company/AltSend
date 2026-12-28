import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type CheckAutoPauseConfig, checkAutoPause } from "./check-auto-pause.js";
import { liftStreamPause } from "./lift-stream-pause.js";
import { recordEmailEvent } from "./record-email-event.js";

// What a lifted pause counts from (D-052). Needs a migrated Postgres. Run `pnpm db:migrate:local`,
// then `pnpm test:db`.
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
// A small sample keeps the tests short. 10 emails with 2 bounces is 20%, far over 4%.
const small: CheckAutoPauseConfig = {
  maxBounceRatePerSend: 0.04,
  maxComplaintRate: 0.2,
  minSample: 5,
  minBounceSample: 5,
  bounceWindow: 20,
};

describe("checkAutoPause after a pause is lifted", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let eventCounter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example After Lift ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `reader${counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id, contactId: contact.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  // Mail that SES took at `sentAt`. `createdAt` is when it was queued, and defaults to the same time.
  async function addMail(
    setup: Setup,
    howMany: number,
    options: {
      stream?: "transactional" | "marketing";
      sentAt: Date | null;
      createdAt?: Date;
    },
  ) {
    const rows = await db
      .insert(messages)
      .values(
        Array.from({ length: howMany }, () => ({
          accountId: setup.accountId,
          domainId: setup.domainId,
          contactId: setup.contactId,
          stream: options.stream ?? ("transactional" as const),
          fromAddress: "hello@verified.example.com",
          subject: "Example subject",
          status: "sent" as const,
          sentAt: options.sentAt,
          createdAt: options.createdAt ?? options.sentAt ?? now,
        })),
      )
      .returning({ id: messages.id });
    return rows.map((row) => row.id);
  }

  const record = (
    setup: Setup,
    messageId: string,
    type: "hard_bounce" | "complaint",
    occurredAt: Date,
  ) =>
    recordEmailEvent(db, {
      accountId: setup.accountId,
      messageId,
      type,
      sourceEventId: `after-lift-${++eventCounter}`,
      occurredAt,
    });

  // A pause that was lifted at `liftedAt`.
  const addLiftedPause = (
    setup: Setup,
    liftedAt: Date,
    stream: "transactional" | "marketing" = "transactional",
  ) =>
    db.insert(streamPauses).values({
      accountId: setup.accountId,
      stream,
      reason: "bounce_rate",
      createdAt: new Date(liftedAt.getTime() - HOUR_MS),
      liftedAt,
    });

  const check = (setup: Setup, stream: "transactional" | "marketing" = "transactional") =>
    checkAutoPause(db, small, { accountId: setup.accountId, stream, now });
  const activePauses = async (accountId: string) =>
    (await db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId))).filter(
      (row) => row.liftedAt === null,
    );

  describe("the bounce check", () => {
    it("pauses on old bounces when no pause was ever lifted (the contrast)", async () => {
      const setup = await makeAccount();
      const ids = await addMail(setup, 10, { sentAt: days(2) });
      await record(setup, ids[0] ?? "", "hard_bounce", days(2));
      await record(setup, ids[1] ?? "", "hard_bounce", days(2));
      expect((await check(setup)).decision.pause).toBe(true);
    });

    it("does not pause again on the same old bounces after a lift", async () => {
      const setup = await makeAccount();
      const ids = await addMail(setup, 10, { sentAt: days(2) });
      await record(setup, ids[0] ?? "", "hard_bounce", days(2));
      await record(setup, ids[1] ?? "", "hard_bounce", days(2));
      await addLiftedPause(setup, hours(12));

      const result = await check(setup);

      expect(result.decision.pause).toBe(false);
      expect(result.pause).toBeNull();
      expect(result.window).toEqual({ sent: 0, complaints: 0 });
      expect(result.bounceWindow).toEqual({ emails: 0, hardBounces: 0 });
      expect(await activePauses(setup.accountId)).toEqual([]);
    });

    it("counts mail that SES took after the lift, and pauses on bad news in it", async () => {
      const setup = await makeAccount();
      await addMail(setup, 10, { sentAt: days(2) });
      await addLiftedPause(setup, hours(12));
      const fresh = await addMail(setup, 10, { sentAt: hours(1) });
      await record(setup, fresh[0] ?? "", "hard_bounce", hours(1));
      await record(setup, fresh[1] ?? "", "hard_bounce", hours(1));

      const result = await check(setup);

      expect(result.bounceWindow).toEqual({ emails: 10, hardBounces: 2 });
      expect(result.window.sent).toBe(10);
      expect(result.decision).toMatchObject({ pause: true, reasons: ["bounce_rate"] });
      expect(result.pause?.alreadyPaused).toBe(false);
      expect(await activePauses(setup.accountId)).toHaveLength(1);
    });

    it("judges clean mail after the lift on its own, not with the old bounced mail", async () => {
      const setup = await makeAccount();
      const old = await addMail(setup, 10, { sentAt: days(2) });
      for (const id of old.slice(0, 5)) await record(setup, id, "hard_bounce", days(2));
      await addLiftedPause(setup, hours(12));
      await addMail(setup, 6, { sentAt: hours(1) });

      const result = await check(setup);

      expect(result.bounceWindow).toEqual({ emails: 6, hardBounces: 0 });
      expect(result.decision.pause).toBe(false);
    });

    it("counts an email that was queued before the lift but taken by SES after it", async () => {
      // Mail that waited while the stream was paused goes out after the lift. It counts.
      const setup = await makeAccount();
      await addLiftedPause(setup, hours(12));
      const held = await addMail(setup, 10, { sentAt: hours(1), createdAt: days(2) });
      await record(setup, held[0] ?? "", "hard_bounce", hours(1));
      await record(setup, held[1] ?? "", "hard_bounce", hours(1));

      const result = await check(setup);

      expect(result.bounceWindow).toEqual({ emails: 10, hardBounces: 2 });
      expect(result.decision.pause).toBe(true);
    });

    it("does not count an email with no SES time after a lift", async () => {
      const setup = await makeAccount();
      await addLiftedPause(setup, hours(12));
      await addMail(setup, 10, { sentAt: null, createdAt: hours(1) });
      const result = await check(setup);
      expect(result.bounceWindow).toEqual({ emails: 0, hardBounces: 0 });
      expect(result.window.sent).toBe(0);
    });

    it("counts from the latest lift when there were two", async () => {
      const setup = await makeAccount();
      await addLiftedPause(setup, days(10));
      await addLiftedPause(setup, days(1));
      // Between the two lifts: not counted. After the latest lift: counted.
      await addMail(setup, 4, { sentAt: days(5) });
      await addMail(setup, 3, { sentAt: hours(2) });
      const result = await check(setup);
      expect(result.window.sent).toBe(3);
      expect(result.bounceWindow?.emails).toBe(3);
    });

    it("keeps counting from the last lift while a newer pause is active", async () => {
      const setup = await makeAccount();
      await addMail(setup, 4, { sentAt: days(5) });
      await addLiftedPause(setup, days(1));
      await addMail(setup, 3, { sentAt: hours(2) });
      // The stream paused again after the lift. It is judged again while it is paused.
      await db
        .insert(streamPauses)
        .values({ accountId: setup.accountId, stream: "transactional", reason: "bounce_rate" });
      const result = await check(setup);
      expect(result.window.sent).toBe(3);
    });

    it("counts mail taken at the very moment of the lift, and not mail one moment before", async () => {
      const setup = await makeAccount();
      const liftedAt = hours(6);
      await addLiftedPause(setup, liftedAt);
      await addMail(setup, 2, { sentAt: new Date(liftedAt.getTime() - 1) });
      await addMail(setup, 3, { sentAt: liftedAt });
      const result = await check(setup);
      expect(result.window.sent).toBe(3);
      expect(result.bounceWindow?.emails).toBe(3);
    });

    it("counts from the lift of this stream only", async () => {
      const setup = await makeAccount();
      await addLiftedPause(setup, hours(12), "marketing");
      await addMail(setup, 10, { sentAt: days(2) });
      const result = await check(setup, "transactional");
      expect(result.window.sent).toBe(10);
      expect(result.bounceWindow?.emails).toBe(10);
    });

    it("counts from the lift of this account only", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      await addLiftedPause(theirs, hours(12));
      await addMail(mine, 10, { sentAt: days(2) });
      const result = await check(mine);
      expect(result.window.sent).toBe(10);
    });

    it("ignores a pause that is still active, because it is not a lift", async () => {
      const setup = await makeAccount();
      await addMail(setup, 10, { sentAt: days(2) });
      await db
        .insert(streamPauses)
        .values({ accountId: setup.accountId, stream: "transactional", reason: "bounce_rate" });
      expect((await check(setup)).window.sent).toBe(10);
    });
  });

  describe("the complaint check", () => {
    it("does not count complaints that arrived before the lift", async () => {
      const setup = await makeAccount();
      const old = await addMail(setup, 10, { stream: "marketing", sentAt: days(3) });
      for (const id of old.slice(0, 5)) await record(setup, id, "complaint", days(2));
      expect((await check(setup, "marketing")).decision.pause).toBe(true);

      // Stand in for a person lifting that pause: remove it and add one that was lifted.
      await db.delete(streamPauses).where(eq(streamPauses.accountId, setup.accountId));
      await addLiftedPause(setup, hours(12), "marketing");
      await addMail(setup, 10, { stream: "marketing", sentAt: hours(1) });

      const result = await check(setup, "marketing");

      expect(result.window).toEqual({ sent: 10, complaints: 0 });
      expect(result.decision.pause).toBe(false);
    });

    it("counts complaints about mail sent after the lift", async () => {
      const setup = await makeAccount();
      await addLiftedPause(setup, hours(12), "marketing");
      const fresh = await addMail(setup, 10, { stream: "marketing", sentAt: hours(2) });
      for (const id of fresh.slice(0, 3)) await record(setup, id, "complaint", hours(1));

      const result = await check(setup, "marketing");

      expect(result.window).toEqual({ sent: 10, complaints: 3 });
      expect(result.decision).toMatchObject({ pause: true, reasons: ["complaint_rate"] });
    });

    it("counts a late complaint about old mail when it arrives after the lift (D-015)", async () => {
      const setup = await makeAccount();
      const old = await addMail(setup, 4, { stream: "marketing", sentAt: days(3) });
      await addLiftedPause(setup, hours(12), "marketing");
      await record(setup, old[0] ?? "", "complaint", hours(1));
      const result = await check(setup, "marketing");
      expect(result.window).toEqual({ sent: 0, complaints: 1 });
    });

    it("still stops at 30 days when the lift is older than that", async () => {
      const setup = await makeAccount();
      await addLiftedPause(setup, days(40), "marketing");
      const old = await addMail(setup, 4, { stream: "marketing", sentAt: days(39) });
      await record(setup, old[0] ?? "", "complaint", days(35));
      const result = await check(setup, "marketing");
      expect(result.window).toEqual({ sent: 0, complaints: 0 });
    });
  });

  it("works end to end: pause, lift by an owner, no pause on the same mail, pause on new bad mail", async () => {
    // This test uses the real clock, because the lift time is the real time.
    const setup = await makeAccount();
    const real = () => new Date();
    const ago = (ms: number) => new Date(Date.now() - ms);
    const ids = await addMail(setup, 10, { sentAt: ago(2 * DAY_MS) });
    await record(setup, ids[0] ?? "", "hard_bounce", ago(2 * DAY_MS));
    await record(setup, ids[1] ?? "", "hard_bounce", ago(2 * DAY_MS));
    const config = small;
    const first = await checkAutoPause(db, config, {
      accountId: setup.accountId,
      stream: "transactional",
      now: real(),
    });
    expect(first.decision.pause).toBe(true);

    const lifted = await liftStreamPause(
      db,
      { kind: "person", accountId: setup.accountId, userId: "usr_exampleowner", role: "owner" },
      { stream: "transactional" },
    );
    expect(lifted).toMatchObject({ ok: true, lifted: true });

    const second = await checkAutoPause(db, config, {
      accountId: setup.accountId,
      stream: "transactional",
      now: real(),
    });
    expect(second.decision.pause).toBe(false);
    expect(await activePauses(setup.accountId)).toEqual([]);

    // New mail after the lift, and new bad news on it, pauses the stream again.
    const fresh = await addMail(setup, 10, { sentAt: real() });
    await record(setup, fresh[0] ?? "", "hard_bounce", real());
    await record(setup, fresh[1] ?? "", "hard_bounce", real());
    const third = await checkAutoPause(db, config, {
      accountId: setup.accountId,
      stream: "transactional",
      now: real(),
    });
    expect(third.decision.pause).toBe(true);
    expect(await activePauses(setup.accountId)).toHaveLength(1);
  });
});
