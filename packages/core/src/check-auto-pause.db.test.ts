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
import { DEFAULT_AUTO_PAUSE_RATES } from "@altsend/safeguards";
import { afterAll, describe, expect, it } from "vitest";
import { type CheckAutoPauseConfig, checkAutoPause } from "./check-auto-pause.js";
import { recordEmailEvent } from "./record-email-event.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const now = new Date("2026-12-22T12:00:00Z");
const DAY_MS = 86_400_000;
// A high complaint limit and a small sample keep the tests short.
const small: CheckAutoPauseConfig = {
  maxBounceRatePerSend: 0.04,
  maxComplaintRate: 0.2,
  minSample: 5,
  minBounceSample: 5,
  bounceWindow: 20,
};

describe("checkAutoPause", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  // Each test gets its own account, with one verified domain and one contact to hang mail on.
  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Check ${++counter}` })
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
    // Remove only the rows these tests made, children first.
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

  // Adds many messages at once and returns their IDs.
  async function addMessages(
    setup: Setup,
    howMany: number,
    options: {
      stream?: "transactional" | "marketing";
      status?: "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
      createdAt?: Date;
    } = {},
  ) {
    const rows = await db
      .insert(messages)
      .values(
        Array.from({ length: howMany }, () => ({
          accountId: setup.accountId,
          domainId: setup.domainId,
          contactId: setup.contactId,
          stream: options.stream ?? ("marketing" as const),
          fromAddress: "hello@verified.example.com",
          subject: "Example subject",
          status: options.status ?? ("sent" as const),
          createdAt: options.createdAt ?? new Date(now.getTime() - DAY_MS),
        })),
      )
      .returning({ id: messages.id });
    return rows.map((row) => row.id);
  }

  let eventCounter = 0;
  const complain = (
    setup: Setup,
    messageId: string,
    options: { type?: "complaint" | "soft_bounce"; occurredAt?: Date; sourceEventId?: string } = {},
  ) =>
    recordEmailEvent(db, {
      accountId: setup.accountId,
      messageId,
      type: options.type ?? "complaint",
      sourceEventId: options.sourceEventId ?? `check-event-${++eventCounter}`,
      occurredAt: options.occurredAt ?? new Date(now.getTime() - DAY_MS),
    });

  const check = (
    setup: Setup,
    stream: "transactional" | "marketing" = "marketing",
    config = small,
  ) => checkAutoPause(db, config, { accountId: setup.accountId, stream, now });
  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));

  it("does not pause when there is no mail", async () => {
    const setup = await makeAccount();
    const result = await check(setup);
    expect(result).toMatchObject({
      decision: { pause: false, complaintRate: null },
      pause: null,
      window: { sent: 0, complaints: 0 },
    });
    expect(await pausesOf(setup.accountId)).toHaveLength(0);
  });

  it("does not pause below the limit", async () => {
    const setup = await makeAccount();
    const ids = await addMessages(setup, 10);
    await complain(setup, ids[0] ?? "");
    const result = await check(setup);
    // 1 of 10 is 10%, under the test limit of 20%.
    expect(result).toMatchObject({
      decision: { pause: false },
      window: { sent: 10, complaints: 1 },
    });
    expect(await pausesOf(setup.accountId)).toHaveLength(0);
  });

  it("pauses that stream at or above the limit, with the reason complaint_rate", async () => {
    const setup = await makeAccount();
    const ids = await addMessages(setup, 10);
    await complain(setup, ids[0] ?? "");
    await complain(setup, ids[1] ?? "");
    const result = await check(setup);
    expect(result.decision).toMatchObject({ pause: true, reasons: ["complaint_rate"] });
    expect(result.pause?.alreadyPaused).toBe(false);
    const rows = await pausesOf(setup.accountId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stream: "marketing",
      reason: "complaint_rate",
      liftedAt: null,
    });
  });

  it("finds its own earlier pause when it runs again", async () => {
    const setup = await makeAccount();
    const ids = await addMessages(setup, 10);
    await complain(setup, ids[0] ?? "");
    await complain(setup, ids[1] ?? "");
    const first = await check(setup);
    const second = await check(setup);
    expect(second.pause).toEqual({ pauseId: first.pause?.pauseId, alreadyPaused: true });
    expect(await pausesOf(setup.accountId)).toHaveLength(1);
  });

  it("never pauses on a sample smaller than the minimum", async () => {
    const setup = await makeAccount();
    const ids = await addMessages(setup, 4);
    await complain(setup, ids[0] ?? "");
    const result = await check(setup);
    // 1 of 4 is 25%, over the limit, but 4 is under the minimum of 5.
    expect(result.decision).toMatchObject({ pause: false, complaintRate: 0.25 });
    expect(await pausesOf(setup.accountId)).toHaveLength(0);
  });

  describe("the real rate of 0.08%", () => {
    const real: CheckAutoPauseConfig = {
      ...DEFAULT_AUTO_PAUSE_RATES,
      minSample: 100,
      minBounceSample: 100,
      bounceWindow: 500,
    };

    it("pauses at exactly 1 complaint in 1,250 emails", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 1250);
      await complain(setup, ids[0] ?? "");
      const result = await check(setup, "marketing", real);
      expect(result.window).toEqual({ sent: 1250, complaints: 1 });
      expect(result.decision.pause).toBe(true);
    });

    it("does not pause at 1 complaint in 1,251 emails", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 1251);
      await complain(setup, ids[0] ?? "");
      const result = await check(setup, "marketing", real);
      expect(result.decision.pause).toBe(false);
    });
  });

  describe("what is counted", () => {
    it("counts only mail that left the queue", async () => {
      const setup = await makeAccount();
      await addMessages(setup, 3, { status: "queued" });
      await addMessages(setup, 3, { status: "failed" });
      await addMessages(setup, 2, { status: "sent" });
      await addMessages(setup, 2, { status: "delivered" });
      await addMessages(setup, 1, { status: "bounced" });
      await addMessages(setup, 1, { status: "complained" });
      const result = await check(setup);
      expect(result.window.sent).toBe(6);
    });

    it("counts only the last 30 days of mail and of complaints", async () => {
      const setup = await makeAccount();
      const old = new Date(now.getTime() - 31 * DAY_MS);
      const oldIds = await addMessages(setup, 10, { createdAt: old });
      const newIds = await addMessages(setup, 10);
      await complain(setup, oldIds[0] ?? "", { occurredAt: old });
      await complain(setup, newIds[0] ?? "");
      const result = await check(setup);
      expect(result.window).toEqual({ sent: 10, complaints: 1 });
    });

    it("counts one message once, even with two complaint events", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 10);
      await complain(setup, ids[0] ?? "");
      await complain(setup, ids[0] ?? "");
      const result = await check(setup);
      expect(result.window.complaints).toBe(1);
      expect(result.decision.pause).toBe(false);
    });

    it("does not count a soft bounce as a complaint", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 10);
      await complain(setup, ids[0] ?? "", { type: "soft_bounce" });
      await complain(setup, ids[1] ?? "", { type: "soft_bounce" });
      const result = await check(setup);
      expect(result.window.complaints).toBe(0);
    });
  });

  describe("streams and accounts", () => {
    it("judges one stream on its own and pauses only that stream", async () => {
      const setup = await makeAccount();
      const bad = await addMessages(setup, 10, { stream: "marketing" });
      await addMessages(setup, 10, { stream: "transactional" });
      await complain(setup, bad[0] ?? "");
      await complain(setup, bad[1] ?? "");

      const transactional = await check(setup, "transactional");
      expect(transactional).toMatchObject({
        decision: { pause: false },
        window: { sent: 10, complaints: 0 },
      });
      const marketing = await check(setup, "marketing");
      expect(marketing.decision.pause).toBe(true);
      const rows = await pausesOf(setup.accountId);
      expect(rows.map((row) => row.stream)).toEqual(["marketing"]);
    });

    it("does not count another account's mail or complaints", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      await addMessages(mine, 10);
      const theirIds = await addMessages(theirs, 10);
      await complain(theirs, theirIds[0] ?? "");
      await complain(theirs, theirIds[1] ?? "");
      const result = await check(mine);
      expect(result).toMatchObject({
        decision: { pause: false },
        window: { sent: 10, complaints: 0 },
      });
      expect(await pausesOf(mine.accountId)).toHaveLength(0);
    });
  });

  describe("hard bounces in the latest emails of the transactional stream (D-018)", () => {
    const days = (n: number) => new Date(now.getTime() - n * DAY_MS);
    // 50 emails in the window, at least 10 to judge. 2 bounces in 50 is exactly 4%.
    const wide: CheckAutoPauseConfig = { ...small, minBounceSample: 10, bounceWindow: 50 };
    const hardBounce = (setup: Setup, messageId: string, sourceEventId?: string) =>
      recordEmailEvent(db, {
        accountId: setup.accountId,
        messageId,
        type: "hard_bounce",
        sourceEventId: sourceEventId ?? `check-bounce-${++eventCounter}`,
        occurredAt: days(1),
      });

    it("pauses at 4% and records the reason bounce_rate", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 50, { stream: "transactional" });
      await hardBounce(setup, ids[0] ?? "");
      const justUnder = await check(setup, "transactional", wide);
      expect(justUnder).toMatchObject({
        decision: { pause: false, bounceRate: 0.02 },
        bounceWindow: { emails: 50, hardBounces: 1 },
      });
      await hardBounce(setup, ids[1] ?? "");
      const atLimit = await check(setup, "transactional", wide);
      expect(atLimit.decision).toMatchObject({ pause: true, reasons: ["bounce_rate"] });
      const rows = await pausesOf(setup.accountId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ stream: "transactional", reason: "bounce_rate" });
    });

    it("looks only at the latest emails, not at older ones", async () => {
      const setup = await makeAccount();
      const older = await addMessages(setup, 10, { stream: "transactional", createdAt: days(5) });
      await addMessages(setup, 20, { stream: "transactional", createdAt: days(1) });
      for (const id of older.slice(0, 5)) await hardBounce(setup, id);
      // The window is the newest 20 emails. All 5 bounces are on older mail outside it.
      const result = await check(setup, "transactional");
      expect(result).toMatchObject({
        decision: { pause: false },
        bounceWindow: { emails: 20, hardBounces: 0 },
      });
    });

    it("looks only at mail that left the queue", async () => {
      const setup = await makeAccount();
      const sentOlder = await addMessages(setup, 10, {
        stream: "transactional",
        createdAt: days(10),
      });
      await addMessages(setup, 10, { stream: "transactional", createdAt: days(3) });
      await addMessages(setup, 10, {
        stream: "transactional",
        status: "queued",
        createdAt: days(1),
      });
      await hardBounce(setup, sentOlder[0] ?? "");
      // Without the queued mail the window holds all 20 sent emails, and 1 of 20 is 5%.
      const result = await check(setup, "transactional");
      expect(result).toMatchObject({
        decision: { pause: true, reasons: ["bounce_rate"] },
        bounceWindow: { emails: 20, hardBounces: 1 },
      });
    });

    it("does not count a soft bounce", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 20, { stream: "transactional" });
      for (const id of ids.slice(0, 5)) await complain(setup, id, { type: "soft_bounce" });
      const result = await check(setup, "transactional");
      expect(result).toMatchObject({
        decision: { pause: false },
        bounceWindow: { emails: 20, hardBounces: 0 },
      });
    });

    it("counts one message once, even with two bounce events", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 50, { stream: "transactional" });
      await hardBounce(setup, ids[0] ?? "");
      await hardBounce(setup, ids[0] ?? "");
      const result = await check(setup, "transactional", wide);
      expect(result).toMatchObject({
        decision: { pause: false },
        bounceWindow: { emails: 50, hardBounces: 1 },
      });
    });

    it("never pauses on fewer emails than the bounce minimum", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 4, { stream: "transactional" });
      for (const id of ids) await hardBounce(setup, id);
      const result = await check(setup, "transactional");
      // 4 of 4 is 100%, but the minimum is 5.
      expect(result).toMatchObject({
        decision: { pause: false, bounceRate: 1 },
        bounceWindow: { emails: 4, hardBounces: 4 },
      });
      expect(await pausesOf(setup.accountId)).toHaveLength(0);
    });

    it("does not judge the marketing stream's bounces", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 20, { stream: "marketing" });
      for (const id of ids) await hardBounce(setup, id);
      const result = await check(setup, "marketing");
      expect(result).toMatchObject({ decision: { pause: false }, bounceWindow: null });
    });

    it("does not count another account's bounces", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      await addMessages(mine, 20, { stream: "transactional" });
      const theirIds = await addMessages(theirs, 20, { stream: "transactional" });
      for (const id of theirIds) await hardBounce(theirs, id);
      const result = await check(mine, "transactional");
      expect(result).toMatchObject({
        decision: { pause: false },
        bounceWindow: { emails: 20, hardBounces: 0 },
      });
    });

    it("records the bounce rate first when both rates are over the limit", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 20, { stream: "transactional" });
      for (const id of ids.slice(0, 2)) await hardBounce(setup, id);
      for (const id of ids.slice(2, 7)) await complain(setup, id);
      const result = await check(setup, "transactional");
      expect(result.decision.reasons).toEqual(["bounce_rate", "complaint_rate"]);
      const rows = await pausesOf(setup.accountId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.reason).toBe("bounce_rate");
    });

    it("refuses a bounce minimum bigger than the window, and pauses nothing", async () => {
      const setup = await makeAccount();
      const ids = await addMessages(setup, 20, { stream: "transactional" });
      for (const id of ids) await hardBounce(setup, id);
      await expect(
        check(setup, "transactional", { ...small, minBounceSample: 21, bounceWindow: 20 }),
      ).rejects.toThrow(/bigger than/);
      await expect(
        check(setup, "transactional", { ...small, bounceWindow: 0, minBounceSample: 1 }),
      ).rejects.toThrow();
      expect(await pausesOf(setup.accountId)).toHaveLength(0);
    });
  });

  it("bad settings throw and pause nothing", async () => {
    const setup = await makeAccount();
    const ids = await addMessages(setup, 10);
    await complain(setup, ids[0] ?? "");
    await expect(check(setup, "marketing", { ...small, minSample: 0 })).rejects.toThrow();
    expect(await pausesOf(setup.accountId)).toHaveLength(0);
  });
});
