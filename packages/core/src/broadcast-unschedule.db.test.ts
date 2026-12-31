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
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { releaseDueBroadcasts, scheduleBroadcastAs } from "./broadcast-send.js";
import {
  createBroadcastDraftAs,
  discardBroadcastAs,
  listBroadcastsAs,
  pullBackSendTimeAs,
  requestBroadcastSendAs,
} from "./broadcasts.js";
import type { PersonCaller } from "./person-caller.js";

// Pulling back an approved send time, and the list filter for the send time (D-130). Needs a
// migrated Postgres: set DATABASE_URL.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["broadcasts:write", "broadcasts:read", "broadcasts:send"];
const HOUR = 60 * 60 * 1000;

describe("a send time that is pulled back", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);
  const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);

  async function setup(
    options: { scopes?: ApiKeyScope[]; controls?: Record<string, unknown> } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Unschedule ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `us${counter}-${run}.example.com`,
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
    // Somebody with a stored opt-in, so a send can be asked for.
    await db.insert(contacts).values({
      accountId: account.id,
      email: `p${counter}-${run}@example.org`,
      subscriptionStatus: "subscribed",
    });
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
    return { accountId: account.id, sender, key: auth.caller as KeyCaller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  async function draft(s: Setup, hours: number | null = 2) {
    const result = await createBroadcastDraftAs(db, s.key, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new in December",
      bodyText: "Hello. Here is the news.",
      ...(hours === null ? {} : { scheduledFor: inHours(hours).toISOString() }),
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

  async function armed(s: Setup, hours = 2) {
    const b = await draft(s, hours);
    const approvalId = await approve(s, b.id);
    const result = await scheduleBroadcastAs(db, s.key, { broadcastId: b.id });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return { b, approvalId };
  }

  const rowOf = async (broadcastId: string) => {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, broadcastId));
    if (!row) throw new Error("Missing.");
    return row;
  };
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
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("pullBackSendTimeAs", () => {
    it("needs the broadcasts:write scope and checks the daily limit", async () => {
      const reader = await setup({ scopes: ["broadcasts:read", "broadcasts:send"] });
      expect(
        await pullBackSendTimeAs(db, reader.key, {
          broadcastId: "bct_abcdefghijklmnopqrstuvwx",
        }),
      ).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      const s = await setup();
      const { b } = await armed(s);
      const made = await createApiKey(db, {
        accountId: s.accountId,
        actor: { type: "person", id: "usr_exampleuser" },
        name: "Limited key",
        scopes: ["broadcasts:write"],
        dailyWriteLimit: 1,
      });
      if (!made.ok) throw new Error("Setup failed.");
      const auth = await authenticateApiKey(db, made.key.secret);
      if (!auth.ok) throw new Error("Setup failed.");
      // The key uses its one change on a new draft, so it is stopped now.
      const mine = await createBroadcastDraftAs(db, auth.caller, {
        name: "One",
        senderId: s.sender.id,
        subject: "One",
        bodyText: "One.",
      });
      expect(mine.ok).toBe(true);
      expect(await pullBackSendTimeAs(db, auth.caller, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
      expect((await rowOf(b.id)).scheduleApprovalId).not.toBeNull();
    });

    it("answers not found for a bad ID, an unknown ID and another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await armed(other);
      for (const broadcastId of ["nope", "bct_000000000000000000000000", theirs.b.id]) {
        expect(await pullBackSendTimeAs(db, s.key, { broadcastId })).toMatchObject({
          ok: false,
          error: { code: "broadcast_not_found" },
        });
      }
      expect((await rowOf(theirs.b.id)).scheduleApprovalId).not.toBeNull();
    });

    it("pulls an armed draft back: no approval, a new revision, the time and the words stay", async () => {
      const s = await setup();
      const { b } = await armed(s);
      const result = await pullBackSendTimeAs(db, s.key, { broadcastId: b.id });
      if (!result.ok) throw new Error("This should work.");
      expect(result.changed).toBe(true);
      expect(result.broadcast).toMatchObject({
        id: b.id,
        scheduleApproved: false,
        revision: b.revision + 1,
        status: "draft",
        subject: b.subject,
        bodyText: b.bodyText,
      });
      expect(result.broadcast.scheduledFor?.getTime()).toBe(b.scheduledFor?.getTime());
      const row = await rowOf(b.id);
      expect(row.scheduleApprovalId).toBeNull();
      expect(row.status).toBe("draft");
      expect(await actions(b.id)).toContain("key:broadcast.schedule_ended");
    });

    it("sends nothing, now or later: the timed job finds nothing to start", async () => {
      const s = await setup();
      const { b } = await armed(s);
      await pullBackSendTimeAs(db, s.key, { broadcastId: b.id });
      const released = await releaseDueBroadcasts(db, {
        now: inHours(3),
        maxLateMs: 24 * HOUR,
        limit: 100,
      });
      expect(released.jobs.filter((job) => job.accountId === s.accountId)).toEqual([]);
      expect(await db.select().from(messages).where(eq(messages.broadcastId, b.id))).toEqual([]);
      expect((await rowOf(b.id)).status).toBe("draft");
    });

    it("needs a new approval to be armed again: the old one does not work", async () => {
      const s = await setup();
      const { b, approvalId } = await armed(s);
      await pullBackSendTimeAs(db, s.key, { broadcastId: b.id });
      // Arming again, with no new approval, is refused.
      expect(await scheduleBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
      });
      expect((await rowOf(b.id)).scheduleApprovalId).toBeNull();
      // A new approval for the new revision arms it again.
      const again = await approve(s, b.id);
      expect(again).not.toBe(approvalId);
      expect(await scheduleBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: true,
        changed: true,
      });
      expect((await rowOf(b.id)).scheduleApprovalId).toBe(again);
    });

    it("is safe to repeat: a draft that is not armed answers changed false and writes nothing", async () => {
      const s = await setup();
      const plain = await draft(s, 2);
      const before = await rowOf(plain.id);
      const result = await pullBackSendTimeAs(db, s.key, { broadcastId: plain.id });
      expect(result).toMatchObject({ ok: true, changed: false });
      const after = await rowOf(plain.id);
      expect(after.revision).toBe(before.revision);
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      expect(await actions(plain.id)).not.toContain("key:broadcast.schedule_ended");

      const { b } = await armed(s);
      await pullBackSendTimeAs(db, s.key, { broadcastId: b.id });
      const second = await pullBackSendTimeAs(db, s.key, { broadcastId: b.id });
      expect(second).toMatchObject({ ok: true, changed: false });
      expect((await rowOf(b.id)).revision).toBe(b.revision + 1);
      expect(
        (await actions(b.id)).filter((a) => a === "key:broadcast.schedule_ended"),
      ).toHaveLength(1);
    });

    it("refuses a broadcast that is not a draft", async () => {
      const s = await setup();
      const { b } = await armed(s);
      await discardBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(await pullBackSendTimeAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_draft" },
      });
    });

    it("does not use or give back an approval, and does not ask for one", async () => {
      const s = await setup();
      const { b, approvalId } = await armed(s);
      const before = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      await pullBackSendTimeAs(db, s.key, { broadcastId: b.id });
      const after = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(after).toHaveLength(before.length);
      const used = after.find((request) => request.id === approvalId);
      expect(used?.usedAt).not.toBeNull();
    });

    it("works for a key in the mode blocked, because it only stops a send", async () => {
      const s = await setup();
      const { b } = await armed(s);
      const made = await createApiKey(db, {
        accountId: s.accountId,
        actor: { type: "person", id: "usr_exampleuser" },
        name: "Blocked key",
        scopes: ["broadcasts:write"],
        approvalMode: "blocked",
      });
      if (!made.ok) throw new Error("Setup failed.");
      const auth = await authenticateApiKey(db, made.key.secret);
      if (!auth.ok) throw new Error("Setup failed.");
      expect(await pullBackSendTimeAs(db, auth.caller, { broadcastId: b.id })).toMatchObject({
        ok: true,
        changed: true,
      });
      expect((await rowOf(b.id)).scheduleApprovalId).toBeNull();
    });
  });

  describe("the list filter schedule", () => {
    it("tells no time, a time that waits for a person, and an armed time apart", async () => {
      const s = await setup();
      const none = await draft(s, null);
      const waiting = await draft(s, 3);
      const { b: armedDraft } = await armed(s, 4);
      const ids = async (schedule: "none" | "needs_approval" | "armed") => {
        const page = await listBroadcastsAs(db, s.key, { schedule });
        if (!page.ok) throw new Error("This should work.");
        return page.broadcasts.map((row) => row.id).sort();
      };
      expect(await ids("none")).toEqual([none.id]);
      expect(await ids("needs_approval")).toEqual([waiting.id]);
      expect(await ids("armed")).toEqual([armedDraft.id]);
      // Without the filter, all three are there.
      const all = await listBroadcastsAs(db, s.key, {});
      if (!all.ok) throw new Error("This should work.");
      expect(all.broadcasts).toHaveLength(3);
    });

    it("moves a draft from armed to needs_approval when it is pulled back", async () => {
      const s = await setup();
      const { b } = await armed(s);
      await pullBackSendTimeAs(db, s.key, { broadcastId: b.id });
      const armedNow = await listBroadcastsAs(db, s.key, { schedule: "armed" });
      const waitingNow = await listBroadcastsAs(db, s.key, { schedule: "needs_approval" });
      if (!armedNow.ok || !waitingNow.ok) throw new Error("This should work.");
      expect(armedNow.broadcasts).toEqual([]);
      expect(waitingNow.broadcasts.map((row) => row.id)).toEqual([b.id]);
    });

    it("counts only drafts for armed and needs_approval, and only the account of the key", async () => {
      const s = await setup();
      const other = await setup();
      const { b } = await armed(s);
      await armed(other);
      await discardBroadcastAs(db, s.key, { broadcastId: b.id });
      const armedList = await listBroadcastsAs(db, s.key, { schedule: "armed" });
      if (!armedList.ok) throw new Error("This should work.");
      expect(armedList.broadcasts).toEqual([]);
      const theirs = await listBroadcastsAs(db, other.key, { schedule: "armed" });
      if (!theirs.ok) throw new Error("This should work.");
      expect(theirs.broadcasts).toHaveLength(1);
    });

    it("works with the other filters and with the pages", async () => {
      const s = await setup();
      await armed(s, 2);
      await armed(s, 3);
      await armed(s, 4);
      const first = await listBroadcastsAs(db, s.key, { schedule: "armed", limit: 2 });
      if (!first.ok) throw new Error("This should work.");
      expect(first.broadcasts).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = await listBroadcastsAs(db, s.key, {
        schedule: "armed",
        limit: 2,
        ...(first.nextCursor === null ? {} : { cursor: first.nextCursor }),
      });
      if (!second.ok) throw new Error("This should work.");
      expect(second.broadcasts).toHaveLength(1);
      const none = await listBroadcastsAs(db, s.key, { schedule: "armed", status: "sent" });
      if (!none.ok) throw new Error("This should work.");
      expect(none.broadcasts).toEqual([]);
    });
  });
});
