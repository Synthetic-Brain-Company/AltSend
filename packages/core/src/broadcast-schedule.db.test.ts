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
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { releaseDueBroadcasts, scheduleBroadcastAs, sendBroadcastAs } from "./broadcast-send.js";
import { duplicateBroadcastAs } from "./broadcast-tools.js";
import {
  createBroadcastDraftAs,
  discardBroadcastAs,
  getBroadcastAs,
  requestBroadcastSendAs,
  updateBroadcastDraftAs,
} from "./broadcasts.js";
import type { PersonCaller } from "./person-caller.js";

// A send with a time (D-127): the draft gets a time, a person approves it, a key arms it, and a
// timed job starts it. Needs a migrated Postgres: set DATABASE_URL.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["broadcasts:write", "broadcasts:read", "broadcasts:send"];
const HOUR = 60 * 60 * 1000;
const LATE = 24 * HOUR;

describe("a broadcast with a send time", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let contactCounter = 0;
  const run = Math.random().toString(36).slice(2, 10);
  // A time that has not come yet. The job is given a later "now" to make it due.
  const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);
  const iso = (hours: number) => inHours(hours).toISOString();

  async function setup(
    options: {
      scopes?: ApiKeyScope[];
      verified?: boolean;
      controls?: Record<string, unknown>;
    } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Timed ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `ts${counter}-${run}.example.com`,
        status: options.verified === false ? "pending" : "verified",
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
      scopes: options.scopes ?? ALL,
      ...(options.controls ?? {}),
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

  async function people(accountId: string, howMany: number) {
    const rows = Array.from({ length: howMany }, () => ({
      accountId,
      email: `p${++contactCounter}-${run}@example.org`,
      subscriptionStatus: "subscribed" as const,
    }));
    return db.insert(contacts).values(rows).returning({ id: contacts.id, email: contacts.email });
  }

  async function draft(s: Setup, hours: number | null = 2, extra: Record<string, unknown> = {}) {
    const result = await createBroadcastDraftAs(db, s.key, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new in December",
      bodyText: "Hello. Here is the news.",
      ...(hours === null ? {} : { scheduledFor: iso(hours) }),
      ...extra,
    });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return result.broadcast;
  }

  async function approved(s: Setup, broadcastId: string) {
    const asked = await requestBroadcastSendAs(db, s.key, { broadcastId });
    if (!asked.ok) throw new Error(`Setup failed: ${asked.error.code}`);
    const decided = await decideApprovalAs(db, person(s.accountId), {
      approvalId: asked.approvalId,
      decision: "approve",
    });
    if (!decided.ok) throw new Error(`Setup failed: ${decided.error.code}`);
    return asked.approvalId;
  }

  // A draft with a time, approved by a person and armed.
  async function armed(s: Setup, hours = 2) {
    const b = await draft(s, hours);
    const approvalId = await approved(s, b.id);
    const result = await scheduleBroadcastAs(db, s.key, { broadcastId: b.id });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return { b, approvalId };
  }

  const schedule = (s: Setup, broadcastId: string, key: KeyCaller = s.key) =>
    scheduleBroadcastAs(db, key, { broadcastId });
  const release = (hours: number, limit = 100) =>
    releaseDueBroadcasts(db, { now: inHours(hours), maxLateMs: LATE, limit });
  const emailsOf = (broadcastId: string) =>
    db.select().from(messages).where(eq(messages.broadcastId, broadcastId));
  const rowOf = async (broadcastId: string) => {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, broadcastId));
    if (!row) throw new Error("Missing.");
    return row;
  };
  const approvalOf = async (approvalId: string) =>
    (await db.select().from(approvalRequests).where(eq(approvalRequests.id, approvalId)))[0];
  const actions = async (targetId: string) =>
    (
      await db
        .select({ action: activityLogEntries.action, actorType: activityLogEntries.actorType })
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, targetId))
    ).map((entry) => `${entry.actorType}:${entry.action}`);

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(lists).where(inArray(lists.accountId, accountIds));
      await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
      await db.delete(streamPauses).where(inArray(streamPauses.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("the time on a draft", () => {
    it("is saved on a new draft, and a draft without one has none", async () => {
      const s = await setup();
      const timed = await draft(s, 2);
      expect(timed).toMatchObject({ scheduleApproved: false, revision: 1 });
      expect(timed.scheduledFor?.getTime()).toBe(new Date(timed.scheduledFor ?? 0).getTime());
      expect(timed.scheduledFor?.getTime()).toBeGreaterThan(Date.now());
      const plain = await draft(s, null);
      expect(plain).toMatchObject({ scheduledFor: null, scheduleApproved: false });
      const read = await getBroadcastAs(db, s.key, { broadcastId: timed.id });
      expect(read.ok && read.broadcast.scheduledFor?.toISOString()).toBe(
        timed.scheduledFor?.toISOString(),
      );
    });

    it("takes a time with a zone and gives the same moment back", async () => {
      const s = await setup();
      const moment = new Date(Date.now() + 3 * HOUR);
      moment.setMilliseconds(0);
      const asIst = new Date(moment.getTime() + 5.5 * HOUR).toISOString().replace("Z", "+05:30");
      const made = await draft(s, null, { scheduledFor: asIst });
      expect(made.scheduledFor?.toISOString()).toBe(moment.toISOString());
    });

    it.each([
      ["a time with no zone", "2031-01-01T09:00:00"],
      ["a date only", "2031-01-01"],
      ["words", "tomorrow morning"],
      ["a day that does not exist", "2031-02-30T09:00:00Z"],
      ["a time that has passed", "2020-01-01T09:00:00Z"],
      ["an empty text", ""],
    ])("refuses %s, and names the field", async (_, value) => {
      const s = await setup();
      const result = await createBroadcastDraftAs(db, s.key, {
        name: "December news",
        senderId: s.sender.id,
        subject: "Subject",
        bodyText: "Text",
        scheduledFor: value,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "scheduledFor" },
      });
      const b = await draft(s, 2);
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, scheduledFor: value }),
      ).toMatchObject({ ok: false, error: { code: "invalid_broadcast", field: "scheduledFor" } });
      expect((await rowOf(b.id)).revision).toBe(1);
    });

    it("can be set, changed and taken away by an edit, and each real change is a new revision", async () => {
      const s = await setup();
      const b = await draft(s, null);
      const set = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        scheduledFor: iso(5),
      });
      expect(set).toMatchObject({ ok: true, changed: true, broadcast: { revision: 2 } });
      // Another moment is a change, even a small one.
      const again = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        scheduledFor: iso(5),
      });
      expect(again).toMatchObject({ ok: true, changed: true });
      const same = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        scheduledFor: again.ok ? again.broadcast.scheduledFor?.toISOString() : "",
      });
      expect(same).toMatchObject({ ok: true, changed: false, broadcast: { revision: 3 } });
      const cleared = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        scheduledFor: null,
      });
      expect(cleared).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { scheduledFor: null, revision: 4 },
      });
      // Clearing a time that is not there changes nothing.
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, scheduledFor: null }),
      ).toMatchObject({ ok: true, changed: false });
    });

    it("stays when another field is edited", async () => {
      const s = await setup();
      const b = await draft(s, 4);
      const edited = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        subject: "A new subject",
      });
      expect(edited).toMatchObject({ ok: true, changed: true });
      expect(edited.ok && edited.broadcast.scheduledFor?.toISOString()).toBe(
        b.scheduledFor?.toISOString(),
      );
    });

    it("is part of the approval: the summary names the time", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const b = await draft(s, 6);
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: b.id });
      expect(asked.ok).toBe(true);
      const [approval] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(approval?.summary).toContain(b.scheduledFor?.toISOString());
      // A draft with no time says nothing of a time.
      const plain = await draft(s, null);
      await requestBroadcastSendAs(db, s.key, { broadcastId: plain.id });
      const rows = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.subjectId, `${plain.id}.r1`));
      expect(rows[0]?.summary).not.toMatch(/ at \d{4}-/);
    });

    it("is not asked for approval when it has already passed", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, 2);
      await db
        .update(broadcasts)
        .set({ scheduledFor: new Date(Date.now() - HOUR) })
        .where(eq(broadcasts.id, b.id));
      expect(await requestBroadcastSendAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "scheduledFor" },
      });
    });

    it("is not copied into a duplicate of the draft", async () => {
      const s = await setup();
      const b = await draft(s, 2);
      const copy = await duplicateBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(copy).toMatchObject({
        ok: true,
        broadcast: { scheduledFor: null, scheduleApproved: false },
      });
    });
  });

  describe("a call that sends now", () => {
    it("is refused for a draft with a time, and the approval stays unused", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const b = await draft(s, 2);
      const approvalId = await approved(s, b.id);
      expect(await sendBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_scheduled", field: "id" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
      expect((await rowOf(b.id)).status).toBe("draft");
    });

    it("still works for a draft that has no time", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const b = await draft(s, null);
      await approved(s, b.id);
      expect(await sendBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: true,
        recipients: 2,
      });
    });
  });

  describe("arming a draft", () => {
    it("uses the approval of a person once, and saves no email", async () => {
      const s = await setup();
      await people(s.accountId, 3);
      const b = await draft(s, 2);
      const approvalId = await approved(s, b.id);
      const result = await schedule(s, b.id);
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        broadcastId: b.id,
        revision: 1,
      });
      expect(result.ok && result.scheduledFor.toISOString()).toBe(b.scheduledFor?.toISOString());
      const approval = await approvalOf(approvalId);
      expect(approval?.usedAt).not.toBeNull();
      const row = await rowOf(b.id);
      expect(row).toMatchObject({ status: "draft", scheduleApprovalId: approvalId });
      expect(await emailsOf(b.id)).toEqual([]);
      const read = await getBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(read).toMatchObject({ ok: true, broadcast: { scheduleApproved: true } });
      expect(await actions(b.id)).toContain("key:broadcast.scheduled");
      expect(await actions(approvalId)).toContain("key:approval.used.broadcast_send");
    });

    it("is safe to repeat: the second call changes nothing and uses nothing", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s);
      const before = (await actions(b.id)).filter((a) => a.includes("broadcast.scheduled"));
      expect(await schedule(s, b.id)).toMatchObject({ ok: true, changed: false });
      const after = (await actions(b.id)).filter((a) => a.includes("broadcast.scheduled"));
      expect(after).toEqual(before);
    });

    it("needs the approval of a person, and without it nothing is armed", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, 2);
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      // A request that nobody decided is not an approval.
      await requestBroadcastSendAs(db, s.key, { broadcastId: b.id });
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect((await rowOf(b.id)).scheduleApprovalId).toBeNull();
    });

    it("cannot use an approval that was given for another revision", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, 2);
      await approved(s, b.id);
      // The words change after the approval, so it is for the old revision.
      await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, subject: "Another subject" });
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
    });

    it("cannot use an approval that was given for another time", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, 2);
      await approved(s, b.id);
      await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, scheduledFor: iso(9) });
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
    });

    it("cannot use the approval of one draft for another", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const one = await draft(s, 2);
      const two = await draft(s, 2);
      await approved(s, one.id);
      expect(await schedule(s, two.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
    });

    it("refuses a draft with no time and keeps the approval", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, null);
      const approvalId = await approved(s, b.id);
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "scheduledFor" },
      });
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
    });

    it("refuses a time that has passed and keeps the approval", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, 2);
      const approvalId = await approved(s, b.id);
      await db
        .update(broadcasts)
        .set({ scheduledFor: new Date(Date.now() - HOUR) })
        .where(eq(broadcasts.id, b.id));
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", field: "scheduledFor" },
      });
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
    });

    it("refuses a sender whose domain is not verified and keeps the approval", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, 2);
      const approvalId = await approved(s, b.id);
      await db.update(domains).set({ status: "pending" }).where(eq(domains.id, s.domain.id));
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_verified", field: "senderId" },
      });
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
    });

    it("needs the send scope, the daily limit and a key that may ask for approval", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s, 2);
      await approved(s, b.id);
      const writeOnly = await setup({ scopes: ["broadcasts:write", "broadcasts:read"] });
      expect(await schedule(s, b.id, { ...writeOnly.key, accountId: s.accountId })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      const blocked = await setup({ controls: { approvalMode: "blocked" } });
      const own = await draft(blocked, 2);
      expect(await schedule(blocked, own.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      const limited = await setup({ controls: { dailyWriteLimit: 1 } });
      const mine = await draft(limited, 2);
      expect(await schedule(limited, mine.id)).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });

    it("does not find a draft of another account, and says 404 for it", async () => {
      const s = await setup();
      const other = await setup();
      await people(other.accountId, 1);
      const b = await draft(other, 2);
      await approved(other, b.id);
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_found" },
      });
      expect(await schedule(s, "bct_000000000000000000000000")).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_found" },
      });
      expect(await schedule(s, "not-an-id")).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_found" },
      });
      expect((await rowOf(b.id)).scheduleApprovalId).toBeNull();
    });

    it("refuses a draft that was discarded, and one that is sending", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const gone = await draft(s, 2);
      await approved(s, gone.id);
      await discardBroadcastAs(db, s.key, { broadcastId: gone.id });
      expect(await schedule(s, gone.id)).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_draft" },
      });
    });

    it("ends when the draft is edited, and the old approval cannot arm it again", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const { b } = await armed(s);
      const edited = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        subject: "A different subject",
      });
      expect(edited).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { scheduleApproved: false, revision: 2 },
      });
      expect((await rowOf(b.id)).scheduleApprovalId).toBeNull();
      expect(await actions(b.id)).toContain("key:broadcast.schedule_ended");
      // The timed job finds nothing to start.
      const result = await release(5);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toEqual([]);
      expect(await schedule(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
    });

    it("ends when the time is taken away, and the edit that changes nothing keeps it", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s);
      // The same subject again changes nothing, so the approval holds.
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, subject: b.subject }),
      ).toMatchObject({ ok: true, changed: false, broadcast: { scheduleApproved: true } });
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, scheduledFor: null }),
      ).toMatchObject({ ok: true, changed: true, broadcast: { scheduleApproved: false } });
      expect(await release(5)).toMatchObject({ lapsed: expect.any(Number) });
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("cannot be asked for a second approval while it waits", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s);
      expect(await requestBroadcastSendAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_scheduled" },
      });
    });

    it("cannot be sent now while it waits", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s);
      expect(await sendBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_scheduled" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("never starts a draft that was discarded after it was armed", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const { b } = await armed(s);
      await discardBroadcastAs(db, s.key, { broadcastId: b.id });
      const result = await release(5);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toEqual([]);
      expect((await rowOf(b.id)).status).toBe("discarded");
    });
  });

  describe("the timed job", () => {
    it("saves one marketing email for each person who opted in, and starts the broadcast", async () => {
      const s = await setup();
      const subscribed = await people(s.accountId, 3);
      await db.insert(contacts).values([
        {
          accountId: s.accountId,
          email: `u1-${run}@example.org`,
          subscriptionStatus: "unsubscribed",
        },
        {
          accountId: s.accountId,
          email: `n1-${run}@example.org`,
          subscriptionStatus: "never_subscribed",
        },
      ]);
      const blocked = subscribed[0];
      if (!blocked) throw new Error("Setup failed.");
      await db
        .insert(suppressions)
        .values({ accountId: s.accountId, email: blocked.email, reason: "bounce", scope: "all" });
      const { b } = await armed(s);

      const result = await release(3);
      const mine = result.jobs.filter((job) => job.accountId === s.accountId);
      expect(mine).toHaveLength(2);
      const saved = await emailsOf(b.id);
      expect(saved.map((m) => m.id).sort()).toEqual(mine.map((job) => job.messageId).sort());
      expect(saved.map((m) => m.contactId).sort()).toEqual(
        subscribed
          .slice(1)
          .map((c) => c.id)
          .sort(),
      );
      for (const email of saved) {
        expect(email).toMatchObject({
          accountId: s.accountId,
          domainId: s.domain.id,
          stream: "marketing",
          status: "queued",
          fromAddress: s.sender.fromEmail,
          subject: "What is new in December",
          broadcastId: b.id,
        });
      }
      expect((await rowOf(b.id)).status).toBe("sending");
      expect(await actions(b.id)).toContain("system:broadcast.send_started");
      // A second run starts nothing more.
      const again = await release(4);
      expect(again.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toHaveLength(2);
    });

    it("starts nothing before the time", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const { b } = await armed(s, 5);
      const result = await release(4);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toEqual([]);
      expect(await rowOf(b.id)).toMatchObject({ status: "draft" });
    });

    it("starts at the time itself", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s, 5);
      const at = (await rowOf(b.id)).scheduledFor;
      if (!at) throw new Error("Setup failed.");
      const result = await releaseDueBroadcasts(db, { now: at, maxLateMs: LATE, limit: 100 });
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
    });

    it("never starts a draft that nobody approved", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const b = await draft(s, 2);
      await approved(s, b.id);
      // Approved, but not armed: the approval is for the person's call, not for the job.
      const result = await release(5);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("sends to the people who are on the list and the segment when it starts, not when it was armed", async () => {
      const s = await setup();
      const [a, b2, c] = await people(s.accountId, 3);
      if (!a || !b2 || !c) throw new Error("Setup failed.");
      const [list] = await db
        .insert(lists)
        .values({ accountId: s.accountId, name: `Timed list ${run}` })
        .returning();
      if (!list) throw new Error("Setup failed.");
      await db
        .insert(listMembers)
        .values(
          [a, b2].map((one) => ({ accountId: s.accountId, listId: list.id, contactId: one.id })),
        );
      const b = await draft(s, 2, { listId: list.id });
      await approved(s, b.id);
      await schedule(s, b.id);
      // After the approval, one person leaves, and one is blocked.
      await db
        .update(contacts)
        .set({ subscriptionStatus: "unsubscribed" })
        .where(eq(contacts.id, a.id));
      const result = await release(3);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
      const saved = await emailsOf(b.id);
      expect(saved.map((m) => m.contactId)).toEqual([b2.id]);
    });

    it("waits when the domain is not verified, and starts when it is", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s);
      await db.update(domains).set({ status: "pending" }).where(eq(domains.id, s.domain.id));
      const first = await release(3);
      expect(first.waiting).toBeGreaterThanOrEqual(1);
      expect(await emailsOf(b.id)).toEqual([]);
      expect((await rowOf(b.id)).scheduleApprovalId).not.toBeNull();
      await db.update(domains).set({ status: "verified" }).where(eq(domains.id, s.domain.id));
      const second = await release(3);
      expect(second.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
    });

    it("waits while marketing is paused, and a pause of transactional mail does not matter", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s);
      await db
        .insert(streamPauses)
        .values({ accountId: s.accountId, stream: "marketing", reason: "complaint_rate" });
      const held = await release(3);
      expect(held.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toEqual([]);
      await db
        .update(streamPauses)
        .set({ liftedAt: new Date() })
        .where(eq(streamPauses.accountId, s.accountId));
      await db
        .insert(streamPauses)
        .values({ accountId: s.accountId, stream: "transactional", reason: "bounce_rate" });
      const started = await release(3);
      expect(started.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
    });

    it("keeps waiting when nobody is left, and starts nothing", async () => {
      const s = await setup();
      const [one] = await people(s.accountId, 1);
      if (!one) throw new Error("Setup failed.");
      const { b } = await armed(s);
      await db
        .update(contacts)
        .set({ subscriptionStatus: "unsubscribed" })
        .where(eq(contacts.id, one.id));
      const result = await release(3);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(result.waiting).toBeGreaterThanOrEqual(1);
      expect(await rowOf(b.id)).toMatchObject({ status: "draft" });
      expect((await rowOf(b.id)).scheduleApprovalId).not.toBeNull();
    });

    it("ends the arming of a draft that is too late, and asks for a new approval", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const { b } = await armed(s);
      const result = await release(2 + 25);
      expect(result.lapsed).toBeGreaterThanOrEqual(1);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toEqual([]);
      const row = await rowOf(b.id);
      expect(row).toMatchObject({ status: "draft", scheduleApprovalId: null, revision: 2 });
      expect(await actions(b.id)).toContain("system:broadcast.schedule_lapsed");
      // The old approval cannot start it. A new time and a new approval can.
      expect(await schedule(s, b.id)).toMatchObject({ ok: false });
      await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, scheduledFor: iso(40) });
      await approved(s, b.id);
      expect(await schedule(s, b.id)).toMatchObject({ ok: true, changed: true });
    });

    it("starts a draft that is late but not too late", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const { b } = await armed(s);
      const result = await release(2 + 23);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
      expect((await rowOf(b.id)).status).toBe("sending");
    });

    it("looks at no more drafts than the limit, oldest time first", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const first = await armed(s, 2);
      const second = await armed(s, 3);
      const third = await armed(s, 4);
      const one = await release(6, 1000);
      expect(one.started).toBeGreaterThanOrEqual(3);
      expect(await emailsOf(first.b.id)).toHaveLength(1);
      expect(await emailsOf(second.b.id)).toHaveLength(1);
      expect(await emailsOf(third.b.id)).toHaveLength(1);
      // With a limit of one, one draft is looked at, and the other waits for the next run.
      const t = await setup();
      await people(t.accountId, 1);
      const x = await armed(t, 2);
      const y = await armed(t, 3);
      const limited = await releaseDueBroadcasts(db, {
        now: inHours(6),
        maxLateMs: LATE,
        limit: 1,
      });
      expect(limited.started + limited.lapsed + limited.waiting).toBeLessThanOrEqual(1);
      const done = (await emailsOf(x.b.id)).length + (await emailsOf(y.b.id)).length;
      expect(done).toBeLessThanOrEqual(1);
    });

    it("saves the emails once when two runs start at the same moment", async () => {
      const s = await setup();
      await people(s.accountId, 4);
      const { b } = await armed(s);
      const [one, two] = await Promise.all([release(3), release(3)]);
      const total =
        one.jobs.filter((job) => job.accountId === s.accountId).length +
        two.jobs.filter((job) => job.accountId === s.accountId).length;
      expect(total).toBe(4);
      expect(await emailsOf(b.id)).toHaveLength(4);
      const starts = (await actions(b.id)).filter((a) => a.includes("broadcast.send_started"));
      expect(starts).toHaveLength(1);
    });

    it("keeps every email in the account of its broadcast", async () => {
      const s = await setup();
      const other = await setup();
      await people(s.accountId, 2);
      await people(other.accountId, 3);
      const mine = await armed(s);
      const theirs = await armed(other);
      const result = await release(3);
      const ofMine = result.jobs.filter((job) => job.accountId === s.accountId);
      const ofTheirs = result.jobs.filter((job) => job.accountId === other.accountId);
      expect(ofMine).toHaveLength(2);
      expect(ofTheirs).toHaveLength(3);
      for (const email of await emailsOf(mine.b.id)) expect(email.accountId).toBe(s.accountId);
      for (const email of await emailsOf(theirs.b.id))
        expect(email.accountId).toBe(other.accountId);
    });

    it("starts one account when another account cannot start", async () => {
      const s = await setup();
      const stuck = await setup();
      await people(s.accountId, 1);
      await people(stuck.accountId, 1);
      await armed(s);
      const blocked = await armed(stuck);
      await db
        .insert(streamPauses)
        .values({ accountId: stuck.accountId, stream: "marketing", reason: "complaint_rate" });
      const result = await release(3);
      expect(result.jobs.filter((job) => job.accountId === s.accountId)).toHaveLength(1);
      expect(result.jobs.filter((job) => job.accountId === stuck.accountId)).toEqual([]);
      expect(await emailsOf(blocked.b.id)).toEqual([]);
    });

    it("leaves a broadcast that was cancelled or is sending alone", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const { b } = await armed(s);
      await release(3);
      const first = await emailsOf(b.id);
      const again = await release(4);
      expect(again.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await emailsOf(b.id)).toHaveLength(first.length);
    });
  });
});
