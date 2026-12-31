import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  listMembers,
  lists,
  messages,
  senderIdentities,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { releaseDueBroadcasts, scheduleBroadcastAs, sendBroadcastAs } from "./broadcast-send.js";
import { createBroadcastDraftAs, requestBroadcastSendAs } from "./broadcasts.js";
import { ceilingMonthStart } from "./marketing-ceiling.js";
import type { PersonCaller } from "./person-caller.js";
import { sendTransactionalAs } from "./send-transactional-as.js";
import { makeMemoryBodyStore } from "./test-support.js";

// The marketing ceiling (D-131): the most marketing emails that one person gets in a calendar
// month. Needs a migrated Postgres: set DATABASE_URL.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = [
  "broadcasts:write",
  "broadcasts:read",
  "broadcasts:send",
  "emails:send",
];
const HOUR = 60 * 60 * 1000;

describe("the marketing ceiling", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let contactCounter = 0;
  const run = Math.random().toString(36).slice(2, 10);
  const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);

  async function setup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Ceiling ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `ce${counter}-${run}.example.com`,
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
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes: ALL,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { accountId: account.id, domain, sender, key: auth.caller as KeyCaller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  async function people(s: Setup, howMany: number) {
    const rows = Array.from({ length: howMany }, () => ({
      accountId: s.accountId,
      email: `p${++contactCounter}-${run}@example.org`,
      subscriptionStatus: "subscribed" as const,
    }));
    return db.insert(contacts).values(rows).returning({ id: contacts.id });
  }

  // An email that was saved for a person earlier, with the time and state that a test needs.
  async function earlier(
    s: Setup,
    contactId: string,
    howMany: number,
    options: {
      stream?: "marketing" | "transactional";
      status?: "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
      createdAt?: Date;
    } = {},
  ) {
    await db.insert(messages).values(
      Array.from({ length: howMany }, () => ({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId,
        stream: options.stream ?? "marketing",
        fromAddress: s.sender.fromEmail,
        subject: "Earlier",
        status: options.status ?? "sent",
        ...(options.createdAt === undefined ? {} : { createdAt: options.createdAt }),
      })),
    );
  }

  async function draft(s: Setup, extra: Record<string, unknown> = {}) {
    const result = await createBroadcastDraftAs(db, s.key, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new in December",
      bodyText: "Hello. Here is the news.",
      ...extra,
    });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return result.broadcast;
  }

  async function approve(s: Setup, broadcastId: string) {
    const asked = await requestBroadcastSendAs(db, s.key, { broadcastId });
    if (!asked.ok) throw new Error(`Setup failed: ${asked.error.code}`);
    const decided = await decideApprovalAs(db, person(s.accountId), {
      approvalId: asked.approvalId,
      decision: "approve",
    });
    if (!decided.ok) throw new Error("Setup failed.");
    return asked.approvalId;
  }

  // A draft, approved, and then sent now with the given ceiling.
  async function sendWith(s: Setup, marketingCeiling: number | null | undefined, extra = {}) {
    const b = await draft(s, extra);
    await approve(s, b.id);
    const input =
      marketingCeiling === undefined
        ? { broadcastId: b.id }
        : { broadcastId: b.id, marketingCeiling };
    return { b, result: await sendBroadcastAs(db, s.key, input) };
  }

  const emailsOf = (broadcastId: string) =>
    db.select().from(messages).where(eq(messages.broadcastId, broadcastId));

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(lists).where(inArray(lists.accountId, accountIds));
      await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("a send now", () => {
    it("has no ceiling when none is given: everyone gets the email, however many they got", async () => {
      for (const marketingCeiling of [undefined, null]) {
        const s = await setup();
        const [heavy] = await people(s, 2);
        await earlier(s, heavy?.id ?? "", 40);
        const { result } = await sendWith(s, marketingCeiling);
        expect(result).toMatchObject({ ok: true, recipients: 2, skippedByCeiling: 0 });
      }
    });

    it("leaves out a person who got the ceiling or more this month, and counts them", async () => {
      const s = await setup();
      const [full, over, under, fresh] = await people(s, 4);
      await earlier(s, full?.id ?? "", 3);
      await earlier(s, over?.id ?? "", 5);
      await earlier(s, under?.id ?? "", 2);
      const { b, result } = await sendWith(s, 3);
      expect(result).toMatchObject({ ok: true, recipients: 2, skippedByCeiling: 2 });
      const got = (await emailsOf(b.id)).map((email) => email.contactId).sort();
      expect(got).toEqual([under?.id, fresh?.id].sort());
    });

    it("counts the emails of this month only: the last moment of last month does not count", async () => {
      const s = await setup();
      const [lastMonth, thisMonth] = await people(s, 2);
      const start = ceilingMonthStart(new Date());
      await earlier(s, lastMonth?.id ?? "", 5, { createdAt: new Date(start.getTime() - 1) });
      await earlier(s, thisMonth?.id ?? "", 1, { createdAt: start });
      const { b, result } = await sendWith(s, 1);
      expect(result).toMatchObject({ ok: true, recipients: 1, skippedByCeiling: 1 });
      expect((await emailsOf(b.id)).map((email) => email.contactId)).toEqual([lastMonth?.id]);
    });

    it("counts queued, sent, delivered, bounced and complained emails, and not a failed one", async () => {
      const s = await setup();
      const states = ["queued", "sent", "delivered", "bounced", "complained"] as const;
      const counted = await people(s, states.length);
      const [failedOnly] = await people(s, 1);
      for (const [index, status] of states.entries()) {
        await earlier(s, counted[index]?.id ?? "", 1, { status });
      }
      await earlier(s, failedOnly?.id ?? "", 4, { status: "failed" });
      const { b, result } = await sendWith(s, 1);
      expect(result).toMatchObject({ ok: true, recipients: 1, skippedByCeiling: states.length });
      expect((await emailsOf(b.id)).map((email) => email.contactId)).toEqual([failedOnly?.id]);
    });

    it("never counts a transactional email", async () => {
      const s = await setup();
      const [chatty] = await people(s, 1);
      await earlier(s, chatty?.id ?? "", 50, { stream: "transactional" });
      const { result } = await sendWith(s, 1);
      expect(result).toMatchObject({ ok: true, recipients: 1, skippedByCeiling: 0 });
    });

    it("counts the emails of earlier broadcasts too, so a second one in a month is held back", async () => {
      const s = await setup();
      await people(s, 3);
      const first = await sendWith(s, 1);
      expect(first.result).toMatchObject({ ok: true, recipients: 3, skippedByCeiling: 0 });
      const second = await sendWith(s, 1);
      expect(second.result).toMatchObject({
        ok: false,
        error: {
          code: "broadcast_no_recipients",
          message: expect.stringContaining("most marketing emails"),
        },
      });
      expect(await emailsOf(second.b.id)).toEqual([]);
    });

    it("gives the approval back when everyone is over the ceiling, so the same send works later", async () => {
      const s = await setup();
      const [one] = await people(s, 1);
      await earlier(s, one?.id ?? "", 2);
      const { b, result } = await sendWith(s, 2);
      expect(result).toMatchObject({ ok: false, error: { code: "broadcast_no_recipients" } });
      const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, b.id));
      expect(row?.status).toBe("draft");
      // The ceiling is lifted: the same draft, with the same approval, now goes.
      const again = await sendBroadcastAs(db, s.key, { broadcastId: b.id, marketingCeiling: 3 });
      expect(again).toMatchObject({ ok: true, recipients: 1, skippedByCeiling: 0 });
    });

    it("says nobody has an opt-in, not the ceiling, when nobody is in the audience at send time", async () => {
      const s = await setup();
      const [one] = await people(s, 1);
      const b = await draft(s);
      await approve(s, b.id);
      // The person leaves after the approval and before the send.
      await db
        .update(contacts)
        .set({ subscriptionStatus: "unsubscribed" })
        .where(eq(contacts.id, one?.id ?? ""));
      const result = await sendBroadcastAs(db, s.key, { broadcastId: b.id, marketingCeiling: 5 });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "broadcast_no_recipients", message: expect.stringContaining("opt-in") },
      });
    });

    it("counts only the people in the audience: a list, and nobody who is suppressed or unsubscribed", async () => {
      const s = await setup();
      const [inList, outsideList, suppressed, unsubscribed, fresh] = await people(s, 5);
      for (const contact of [inList, outsideList, suppressed, unsubscribed]) {
        await earlier(s, contact?.id ?? "", 9);
      }
      const [list] = await db
        .insert(lists)
        .values({ accountId: s.accountId, name: "Example list" })
        .returning();
      if (!list) throw new Error("Setup failed.");
      await db.insert(listMembers).values(
        [inList, suppressed, unsubscribed, fresh].map((contact) => ({
          accountId: s.accountId,
          listId: list.id,
          contactId: contact?.id ?? "",
        })),
      );
      const [row] = await db
        .select({ email: contacts.email })
        .from(contacts)
        .where(eq(contacts.id, suppressed?.id ?? ""));
      await db
        .insert(suppressions)
        .values({ accountId: s.accountId, email: row?.email ?? "", reason: "bounce" });
      await db
        .update(contacts)
        .set({ subscriptionStatus: "unsubscribed" })
        .where(eq(contacts.id, unsubscribed?.id ?? ""));
      const { b, result } = await sendWith(s, 3, { listId: list.id });
      // Only the one person on the list who is subscribed and not suppressed, and who is over the
      // ceiling, is left out and counted. The others are not in the audience.
      expect(result).toMatchObject({ ok: true, recipients: 1, skippedByCeiling: 1 });
      expect((await emailsOf(b.id)).map((email) => email.contactId)).toEqual([fresh?.id]);
    });

    it("counts the people who were left out, and not the account's other people", async () => {
      const s = await setup();
      const [a, b2, c] = await people(s, 3);
      await earlier(s, a?.id ?? "", 4);
      await earlier(s, b2?.id ?? "", 4);
      const { result } = await sendWith(s, 2);
      expect(result).toMatchObject({ ok: true, recipients: 1, skippedByCeiling: 2 });
      expect(c).toBeDefined();
    });

    it("keeps one account's emails out of another account's count", async () => {
      const s = await setup();
      const other = await setup();
      const [mine] = await people(s, 1);
      const [theirs] = await people(other, 1);
      await earlier(other, theirs?.id ?? "", 10);
      const { result } = await sendWith(s, 2);
      expect(result).toMatchObject({ ok: true, recipients: 1, skippedByCeiling: 0 });
      expect(mine).toBeDefined();
    });

    it("lets two broadcasts at the same moment give a person only one email under a ceiling of 1", async () => {
      for (let round = 0; round < 3; round++) {
        const s = await setup();
        const [only] = await people(s, 1);
        const one = await draft(s);
        const two = await draft(s, { name: "Another" });
        await approve(s, one.id);
        await approve(s, two.id);
        const results = await Promise.all([
          sendBroadcastAs(db, s.key, { broadcastId: one.id, marketingCeiling: 1 }),
          sendBroadcastAs(db, s.key, { broadcastId: two.id, marketingCeiling: 1 }),
        ]);
        const total = await db
          .select({ id: messages.id })
          .from(messages)
          .where(eq(messages.contactId, only?.id ?? ""));
        expect(total).toHaveLength(1);
        expect(results.filter((result) => result.ok)).toHaveLength(1);
      }
    });

    it("never holds a transactional email to a person who is over the ceiling", async () => {
      const s = await setup();
      const [over] = await people(s, 1);
      await earlier(s, over?.id ?? "", 10);
      const [contact] = await db
        .select({ email: contacts.email })
        .from(contacts)
        .where(eq(contacts.id, over?.id ?? ""));
      // The marketing send leaves the person out.
      const marketing = await sendWith(s, 3);
      expect(marketing.result).toMatchObject({ ok: false });
      // A transactional email to the same person goes, with the same ceiling in force.
      const sent = await sendTransactionalAs(
        db,
        s.key,
        {
          from: s.sender.fromEmail,
          to: contact?.email ?? "",
          subject: "Your code",
          text: "123456",
        },
        { bodies: makeMemoryBodyStore() },
      );
      expect(sent).toMatchObject({ ok: true });
      const count = await db
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.contactId, over?.id ?? ""));
      // The ten earlier emails and the transactional one. The transactional one is not counted
      // for the next marketing send, so the person is still counted as 10 marketing emails.
      expect(count).toHaveLength(11);
    });

    it("writes no address and no text to the log", async () => {
      const s = await setup();
      await people(s, 1);
      const { b } = await sendWith(s, 1);
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, b.id));
      expect(JSON.stringify(entries)).not.toMatch(/@example|December|Hello/);
    });
  });

  describe("a send with a time", () => {
    async function armedDraft(s: Setup) {
      const b = await draft(s, { scheduledFor: inHours(2).toISOString() });
      await approve(s, b.id);
      const armed = await scheduleBroadcastAs(db, s.key, { broadcastId: b.id });
      if (!armed.ok) throw new Error(`Setup failed: ${armed.error.code}`);
      return b;
    }

    it("applies the ceiling in the timed job, and counts the people left out", async () => {
      const s = await setup();
      const [over, ok] = await people(s, 2);
      const now = inHours(3);
      const start = ceilingMonthStart(now);
      // The emails are from the month of the run, so the run counts them.
      await earlier(s, over?.id ?? "", 2, { createdAt: new Date(start.getTime() + 1000) });
      const b = await armedDraft(s);
      const released = await releaseDueBroadcasts(db, {
        now,
        maxLateMs: 24 * HOUR,
        limit: 100,
        marketingCeiling: 2,
      });
      const mine = released.jobs.filter((job) => job.accountId === s.accountId);
      expect(mine).toHaveLength(1);
      expect(released.skippedByCeiling).toBeGreaterThanOrEqual(1);
      expect((await emailsOf(b.id)).map((email) => email.contactId)).toEqual([ok?.id]);
    });

    it("uses the month of the run, not the month of the clock: last month's emails do not count", async () => {
      const s = await setup();
      const [one] = await people(s, 1);
      const now = inHours(3);
      const start = ceilingMonthStart(now);
      await earlier(s, one?.id ?? "", 5, { createdAt: new Date(start.getTime() - 1000) });
      const b = await armedDraft(s);
      const released = await releaseDueBroadcasts(db, {
        now,
        maxLateMs: 24 * HOUR,
        limit: 100,
        marketingCeiling: 1,
      });
      expect(released.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
      expect(await emailsOf(b.id)).toHaveLength(1);
    });

    it("waits, and keeps the draft armed, when everyone is over the ceiling", async () => {
      const s = await setup();
      const [one] = await people(s, 1);
      const now = inHours(3);
      await earlier(s, one?.id ?? "", 1, { createdAt: ceilingMonthStart(now) });
      const b = await armedDraft(s);
      const released = await releaseDueBroadcasts(db, {
        now,
        maxLateMs: 24 * HOUR,
        limit: 100,
        marketingCeiling: 1,
      });
      expect(released.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, b.id));
      expect(row).toMatchObject({ status: "draft" });
      expect(row?.scheduleApprovalId).not.toBeNull();
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("has no ceiling when none is given", async () => {
      const s = await setup();
      const [one] = await people(s, 1);
      const now = inHours(3);
      await earlier(s, one?.id ?? "", 60, { createdAt: ceilingMonthStart(now) });
      const b = await armedDraft(s);
      const released = await releaseDueBroadcasts(db, { now, maxLateMs: 24 * HOUR, limit: 100 });
      expect(released.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
      expect(await emailsOf(b.id)).toHaveLength(1);
    });
  });
});
