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
  segments,
  senderIdentities,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { sendBroadcastAs } from "./broadcast-send.js";
import { duplicateBroadcastAs } from "./broadcast-tools.js";
import {
  createBroadcastDraftAs,
  getBroadcastAs,
  listBroadcastsAs,
  requestBroadcastSendAs,
  updateBroadcastDraftAs,
} from "./broadcasts.js";
import type { PersonCaller } from "./person-caller.js";
import { createSegmentAs, updateSegmentAs } from "./segments.js";

// A broadcast draft that uses a segment (D-126): it copies the rule, and it reaches only the
// people that the rule, the list, the opt-in and the suppression check all allow. Needs a migrated
// Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = [
  "segments:read",
  "segments:write",
  "broadcasts:write",
  "broadcasts:read",
  "broadcasts:send",
];

const PRO = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }] };
const FREE = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "free" }] };

describe("broadcasts and segments", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  let people = 0;

  async function setup(scopes: ApiKeyScope[] = ALL) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Audience ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `sa${counter}-${run}.example.com`,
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
      scopes,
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

  async function contact(
    s: Setup,
    plan: string | null,
    extra: Partial<typeof contacts.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `p${++people}-${run}@example.org`,
        subscriptionStatus: "subscribed",
        attributes: plan === null ? {} : { plan },
        ...extra,
      })
      .returning({ id: contacts.id, email: contacts.email });
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function segment(s: Setup, rule: unknown = PRO, name = "Pro users") {
    const result = await createSegmentAs(db, s.key, { name, rule });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return result.segment;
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

  async function approved(s: Setup, broadcastId: string) {
    const asked = await requestBroadcastSendAs(db, s.key, { broadcastId });
    if (!asked.ok) throw new Error(`Setup failed: ${asked.error.code}`);
    const decided = await decideApprovalAs(db, person(s.accountId), {
      approvalId: asked.approvalId,
      decision: "approve",
    });
    if (!decided.ok) throw new Error(`Setup failed: ${decided.error.code}`);
    return asked;
  }

  const stored = async (id: string) => {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, id));
    return row;
  };
  const emailsOf = (broadcastId: string) =>
    db.select().from(messages).where(eq(messages.broadcastId, broadcastId));

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(segments).where(inArray(segments.accountId, accountIds));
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

  describe("choosing a segment for a draft", () => {
    it("copies the rule into the draft, and shows the segment ID", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      expect(b.segmentId).toBe(seg.id);
      const row = await stored(b.id);
      expect(row?.segmentId).toBe(seg.id);
      expect(row?.audienceRule).toEqual(PRO);
    });

    it("has no segment unless one is chosen", async () => {
      const s = await setup();
      const b = await draft(s);
      expect(b.segmentId).toBeNull();
      const row = await stored(b.id);
      expect(row?.audienceRule).toBeNull();
    });

    it("shows the segment ID when the draft is read and when drafts are listed, but not the rule", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      const read = await getBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(read).toMatchObject({ ok: true, broadcast: { segmentId: seg.id } });
      expect(JSON.stringify(read)).not.toContain("audienceRule");
      const listed = await listBroadcastsAs(db, s.key, {});
      expect(listed.ok && listed.broadcasts[0]?.segmentId).toBe(seg.id);
    });

    it.each([
      ["a segment of another account", "other"],
      ["a segment that does not exist", `seg_${"z".repeat(24)}`],
      ["an ID that is not a segment ID", "nope"],
    ])("refuses %s, and makes no draft", async (_label, which) => {
      const s = await setup();
      const other = await setup();
      const theirs = await segment(other);
      const segmentId = which === "other" ? theirs.id : which;
      expect(
        await createBroadcastDraftAs(db, s.key, {
          name: "X",
          senderId: s.sender.id,
          subject: "Hello",
          bodyText: "Hello",
          segmentId,
        }),
      ).toMatchObject({
        ok: false,
        error: { code: "segment_not_found", field: "segmentId" },
      });
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("changes the segment of a draft, bumps the revision, and copies the new rule", async () => {
      const s = await setup();
      const pro = await segment(s, PRO);
      const free = await segment(s, FREE, "Free users");
      const b = await draft(s, { segmentId: pro.id });
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        segmentId: free.id,
      });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { segmentId: free.id, revision: b.revision + 1 },
      });
      expect((await stored(b.id))?.audienceRule).toEqual(FREE);
    });

    it("takes the segment away with null, and says changed false when there was none", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      const cleared = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        segmentId: null,
      });
      expect(cleared).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { segmentId: null, revision: b.revision + 1 },
      });
      const row = await stored(b.id);
      expect(row?.audienceRule).toBeNull();
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, segmentId: null }),
      ).toMatchObject({ ok: true, changed: false, broadcast: { revision: b.revision + 1 } });
    });

    it("says changed false when the same segment with the same rule is chosen again", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, segmentId: seg.id }),
      ).toMatchObject({ ok: true, changed: false, broadcast: { revision: b.revision } });
    });

    it("takes the newest rule when the same segment is chosen again after it changed", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      await updateSegmentAs(db, s.key, { segmentId: seg.id, rule: FREE });
      // The draft still has the old rule. Nothing changed it.
      expect((await stored(b.id))?.audienceRule).toEqual(PRO);
      const again = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        segmentId: seg.id,
      });
      expect(again).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { revision: b.revision + 1 },
      });
      expect((await stored(b.id))?.audienceRule).toEqual(FREE);
    });

    it("changes the segment together with other fields in one revision", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s);
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        name: "New name",
        segmentId: seg.id,
      });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { name: "New name", segmentId: seg.id, revision: b.revision + 1 },
      });
    });

    it("refuses a segment that is not valid on change, and leaves the draft as it was", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await segment(other);
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      for (const segmentId of [theirs.id, `seg_${"z".repeat(24)}`, "nope"]) {
        expect(
          await updateBroadcastDraftAs(db, s.key, {
            broadcastId: b.id,
            name: "Should not stick",
            segmentId,
          }),
        ).toMatchObject({ ok: false, error: { code: "segment_not_found", field: "segmentId" } });
      }
      const row = await stored(b.id);
      expect(row).toMatchObject({ name: "December news", segmentId: seg.id, revision: b.revision });
    });

    it("logs the change by ID only", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      expect(JSON.stringify(entries)).not.toContain("plan");
      expect(entries.some((e) => e.action === "broadcast.created" && e.targetId === b.id)).toBe(
        true,
      );
    });

    it("copies the segment and its rule when a draft is duplicated", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      // The segment changes after the draft. The copy takes the rule of the draft, not the newest.
      await updateSegmentAs(db, s.key, { segmentId: seg.id, rule: FREE });
      const copy = await duplicateBroadcastAs(db, s.key, { broadcastId: b.id });
      if (!copy.ok) throw new Error("This should work.");
      expect(copy.broadcast.segmentId).toBe(seg.id);
      expect((await stored(copy.broadcast.id))?.audienceRule).toEqual(PRO);
    });
  });

  describe("who a broadcast reaches", () => {
    it("reaches only the people that meet the rule, with a stored opt-in and no suppression", async () => {
      const s = await setup();
      const seg = await segment(s);
      const reached = [await contact(s, "pro"), await contact(s, "pro")];
      await contact(s, "free");
      await contact(s, null);
      await contact(s, "pro", { subscriptionStatus: "never_subscribed" });
      await contact(s, "pro", { subscriptionStatus: "unsubscribed" });
      const blocked = await contact(s, "pro");
      await db.insert(suppressions).values({
        accountId: s.accountId,
        email: blocked.email,
        reason: "bounce",
        scope: "all",
      });
      const b = await draft(s, { segmentId: seg.id });
      const asked = await approved(s, b.id);
      expect(asked.ok && asked.recipients).toBe(2);
      const result = await sendBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(result).toMatchObject({ ok: true, recipients: 2 });
      const saved = await emailsOf(b.id);
      expect(saved.map((m) => m.contactId).sort()).toEqual(reached.map((r) => r.id).sort());
    });

    it("needs the list as well: a person must be on the list and meet the rule", async () => {
      const s = await setup();
      const [list] = await db
        .insert(lists)
        .values({ accountId: s.accountId, name: "Example list" })
        .returning();
      if (!list) throw new Error("Setup failed.");
      const both = await contact(s, "pro");
      const onlyRule = await contact(s, "pro");
      const onlyList = await contact(s, "free");
      await db.insert(listMembers).values([
        { accountId: s.accountId, listId: list.id, contactId: both.id },
        { accountId: s.accountId, listId: list.id, contactId: onlyList.id },
      ]);
      void onlyRule;
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id, listId: list.id });
      await approved(s, b.id);
      expect(await sendBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: true,
        recipients: 1,
      });
      expect((await emailsOf(b.id)).map((m) => m.contactId)).toEqual([both.id]);
    });

    it("says so in the approval summary, and asks the person to approve the count", async () => {
      const s = await setup();
      const seg = await segment(s);
      await contact(s, "pro");
      await contact(s, "free");
      const b = await draft(s, { segmentId: seg.id });
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: b.id });
      if (!asked.ok) throw new Error("This should work.");
      expect(asked.recipients).toBe(1);
      const [approval] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(approval?.summary).toContain("1 person");
      expect(approval?.summary).toContain("segment");
      // The summary does not hold a part of the rule.
      expect(approval?.summary).not.toContain("plan");
    });

    it("does not widen an approved audience when the segment changes later", async () => {
      const s = await setup();
      const seg = await segment(s, PRO);
      const pro = await contact(s, "pro");
      await contact(s, "free");
      const b = await draft(s, { segmentId: seg.id });
      await approved(s, b.id);
      // After the approval, the segment is changed to a rule that reaches the other person.
      await updateSegmentAs(db, s.key, { segmentId: seg.id, rule: { conditions: [] } });
      await updateSegmentAs(db, s.key, {
        segmentId: seg.id,
        rule: { conditions: [{ type: "name", field: "firstName", op: "missing" }] },
      });
      const result = await sendBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(result).toMatchObject({ ok: true, recipients: 1 });
      expect((await emailsOf(b.id)).map((m) => m.contactId)).toEqual([pro.id]);
    });

    it("needs a new approval after the segment of a draft is changed", async () => {
      const s = await setup();
      const seg = await segment(s, PRO);
      const free = await segment(s, FREE, "Free users");
      await contact(s, "pro");
      await contact(s, "free");
      const b = await draft(s, { segmentId: seg.id });
      await approved(s, b.id);
      await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, segmentId: free.id });
      // The approval was for version 1. The draft is now version 2.
      expect(await sendBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
      });
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("refuses to ask for a send when nobody meets the rule", async () => {
      const s = await setup();
      const seg = await segment(s, FREE);
      await contact(s, "pro");
      const b = await draft(s, { segmentId: seg.id });
      expect(await requestBroadcastSendAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_no_recipients" },
      });
    });

    it("never reaches a person who unsubscribed or was blocked after the approval", async () => {
      const s = await setup();
      const seg = await segment(s);
      const stays = await contact(s, "pro");
      const leaves = await contact(s, "pro");
      const b = await draft(s, { segmentId: seg.id });
      await approved(s, b.id);
      await db.insert(suppressions).values({
        accountId: s.accountId,
        email: leaves.email,
        reason: "unsubscribe",
        scope: "marketing",
      });
      expect(await sendBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: true,
        recipients: 1,
      });
      expect((await emailsOf(b.id)).map((m) => m.contactId)).toEqual([stays.id]);
    });

    it("throws instead of widening the audience when a saved rule is damaged", async () => {
      const s = await setup();
      const seg = await segment(s);
      await contact(s, "pro");
      const b = await draft(s, { segmentId: seg.id });
      await approved(s, b.id);
      // A rule that is not valid (no conditions). It must never turn into "everybody".
      await db
        .update(broadcasts)
        .set({ audienceRule: { conditions: [] } })
        .where(eq(broadcasts.id, b.id));
      await expect(sendBroadcastAs(db, s.key, { broadcastId: b.id })).rejects.toThrow();
      await expect(requestBroadcastSendAs(db, s.key, { broadcastId: b.id })).rejects.toThrow();
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("keeps a draft's own rule when its segment is deleted from the database", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s, { segmentId: seg.id });
      // The foreign key stops a segment from being deleted while a draft uses it.
      await expect(db.delete(segments).where(eq(segments.id, seg.id))).rejects.toThrow();
      expect((await stored(b.id))?.segmentId).toBe(seg.id);
    });

    it("refuses a draft with a segment ID but no rule, or a rule but no segment ID", async () => {
      const s = await setup();
      const seg = await segment(s);
      const b = await draft(s);
      await expect(
        db.update(broadcasts).set({ segmentId: seg.id }).where(eq(broadcasts.id, b.id)),
      ).rejects.toThrow();
      await expect(
        db.update(broadcasts).set({ audienceRule: PRO }).where(eq(broadcasts.id, b.id)),
      ).rejects.toThrow();
    });
  });
});
