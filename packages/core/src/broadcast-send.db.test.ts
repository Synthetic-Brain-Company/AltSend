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
import { sendBroadcastAs } from "./broadcast-send.js";
import {
  createBroadcastDraftAs,
  discardBroadcastAs,
  requestBroadcastSendAs,
  updateBroadcastDraftAs,
} from "./broadcasts.js";
import type { PersonCaller } from "./person-caller.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["broadcasts:write", "broadcasts:read", "broadcasts:send"];

describe("sending an approved broadcast", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let contactCounter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function setup(
    options: {
      scopes?: ApiKeyScope[];
      verified?: boolean;
      controls?: Record<string, unknown>;
    } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Send ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `bs${counter}-${run}.example.com`,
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
    const key = await makeKey(account.id, options.scopes ?? ALL, options.controls);
    return { accountId: account.id, domain, sender, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    controls: Record<string, unknown> = {},
  ): Promise<KeyCaller> {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
      ...controls,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return auth.caller;
  }

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  async function people(
    accountId: string,
    howMany: number,
    status: "subscribed" | "unsubscribed" | "never_subscribed" = "subscribed",
  ) {
    const rows = Array.from({ length: howMany }, () => ({
      accountId,
      email: `p${++contactCounter}-${run}@example.org`,
      subscriptionStatus: status,
    }));
    const made: { id: string; email: string }[] = [];
    for (let start = 0; start < rows.length; start += 1000) {
      made.push(
        ...(await db
          .insert(contacts)
          .values(rows.slice(start, start + 1000))
          .returning({ id: contacts.id, email: contacts.email })),
      );
    }
    return made;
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

  // Asks for the send and has a person approve it, as a person would in the dashboard.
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

  const send = (s: Setup, broadcastId: string, key: KeyCaller = s.key) =>
    sendBroadcastAs(db, key, { broadcastId });
  const emailsOf = (broadcastId: string) =>
    db.select().from(messages).where(eq(messages.broadcastId, broadcastId));
  const statusOf = async (broadcastId: string) =>
    (await db.select().from(broadcasts).where(eq(broadcasts.id, broadcastId)))[0]?.status;
  const approvalOf = async (approvalId: string) =>
    (await db.select().from(approvalRequests).where(eq(approvalRequests.id, approvalId)))[0];

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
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

  describe("what a send saves", () => {
    it("saves one queued marketing email for each person with a stored opt-in and no suppression", async () => {
      const s = await setup();
      const subscribed = await people(s.accountId, 3);
      await people(s.accountId, 2, "unsubscribed");
      await people(s.accountId, 2, "never_subscribed");
      const blocked = (await people(s.accountId, 1))[0];
      if (!blocked) throw new Error("Setup failed.");
      await db
        .insert(suppressions)
        .values({ accountId: s.accountId, email: blocked.email, reason: "bounce", scope: "all" });
      const b = await draft(s);
      const approvalId = await approved(s, b.id);

      const result = await send(s, b.id);
      expect(result).toMatchObject({ ok: true, broadcastId: b.id, revision: 1, recipients: 3 });
      if (!result.ok) return;
      const saved = await emailsOf(b.id);
      expect(saved.map((m) => m.id).sort()).toEqual([...result.messageIds].sort());
      expect(saved.map((m) => m.contactId).sort()).toEqual(subscribed.map((c) => c.id).sort());
      for (const email of saved) {
        expect(email).toMatchObject({
          accountId: s.accountId,
          domainId: s.domain.id,
          stream: "marketing",
          status: "queued",
          fromAddress: s.sender.fromEmail,
          fromName: "Example News",
          subject: "What is new in December",
          broadcastId: b.id,
          sendingStartedAt: null,
          sentAt: null,
          idempotencyKey: null,
        });
      }
      expect(await statusOf(b.id)).toBe("sending");
      expect((await approvalOf(approvalId))?.usedAt).not.toBeNull();
    });

    it("writes the activity log with no address and no text", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const b = await draft(s);
      await approved(s, b.id);
      await send(s, b.id);
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      const started = entries.filter((e) => e.action === "broadcast.send_started");
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "broadcast",
        targetId: b.id,
      });
      expect(entries.some((e) => e.action === "approval.used.broadcast_send")).toBe(true);
      const text = JSON.stringify(entries);
      expect(text).not.toContain("@example.org");
      expect(text).not.toContain("Hello. Here is the news.");
    });

    it("sends only to the people on the list of the broadcast", async () => {
      const s = await setup();
      const onList = await people(s.accountId, 2);
      await people(s.accountId, 3);
      const [list] = await db
        .insert(lists)
        .values({ accountId: s.accountId, name: `Example list ${run}` })
        .returning();
      if (!list) throw new Error("Setup failed.");
      await db
        .insert(listMembers)
        .values(onList.map((c) => ({ accountId: s.accountId, listId: list.id, contactId: c.id })));
      const b = await draft(s, { listId: list.id });
      await approved(s, b.id);
      const result = await send(s, b.id);
      expect(result).toMatchObject({ ok: true, recipients: 2 });
      expect((await emailsOf(b.id)).map((m) => m.contactId).sort()).toEqual(
        onList.map((c) => c.id).sort(),
      );
    });

    it("sends to nobody in another account", async () => {
      const s = await setup();
      const other = await setup();
      await people(s.accountId, 1);
      const theirs = await people(other.accountId, 4);
      const b = await draft(s);
      await approved(s, b.id);
      const result = await send(s, b.id);
      expect(result).toMatchObject({ ok: true, recipients: 1 });
      const saved = await emailsOf(b.id);
      expect(saved.every((m) => m.accountId === s.accountId)).toBe(true);
      expect(saved.some((m) => theirs.some((c) => c.id === m.contactId))).toBe(false);
    });

    it("saves a send of more than one insert, each person once", async () => {
      const s = await setup();
      const everyone = await people(s.accountId, 2350);
      const b = await draft(s);
      await approved(s, b.id);
      const result = await send(s, b.id);
      expect(result).toMatchObject({ ok: true, recipients: 2350 });
      if (!result.ok) return;
      expect(new Set(result.messageIds).size).toBe(2350);
      const saved = await emailsOf(b.id);
      expect(saved).toHaveLength(2350);
      expect(new Set(saved.map((m) => m.contactId))).toEqual(new Set(everyone.map((c) => c.id)));
    }, 60_000);

    it("lets the database refuse a second email of the same broadcast to the same person", async () => {
      const s = await setup();
      const [one] = await people(s.accountId, 1);
      if (!one) throw new Error("Setup failed.");
      const b = await draft(s);
      await approved(s, b.id);
      await send(s, b.id);
      await expect(
        db.insert(messages).values({
          accountId: s.accountId,
          domainId: s.domain.id,
          contactId: one.id,
          stream: "marketing",
          fromAddress: s.sender.fromEmail,
          subject: "Again",
          broadcastId: b.id,
        }),
      ).rejects.toThrow();
    });
  });

  describe("who may send", () => {
    it("needs the broadcasts:send scope, and saves nothing without it", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      const approvalId = await approved(s, b.id);
      const writer = await makeKey(s.accountId, ["broadcasts:write", "broadcasts:read"]);
      const result = await send(s, b.id, writer);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "missing_scope", message: expect.stringContaining("broadcasts:send") },
      });
      expect(await emailsOf(b.id)).toEqual([]);
      expect(await statusOf(b.id)).toBe("draft");
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
    });

    it.each(["", "bct_short", "x".repeat(40), "lst_aaaaaaaaaaaaaaaaaaaaaaaa"])(
      "answers not found for the ID %j",
      async (id) => {
        const s = await setup();
        expect(await send(s, id)).toMatchObject({
          ok: false,
          error: { code: "broadcast_not_found", field: "id" },
        });
      },
    );

    it("answers not found for the broadcast of another account, and does not use its approval", async () => {
      const s = await setup();
      const other = await setup();
      await people(other.accountId, 1);
      const b = await draft(other);
      const approvalId = await approved(other, b.id);
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_found" },
      });
      expect(await statusOf(b.id)).toBe("draft");
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
    });

    it("refuses a key that may not ask for approval", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      await people(s.accountId, 1);
      const b = await draft(s);
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("is stopped by the daily limit of the key, and keeps the second approval", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      await people(s.accountId, 1);
      // The key makes drafts too, and a draft counts as a write. A second key has the limit alone.
      const maker = await makeKey(s.accountId, ["broadcasts:write", "broadcasts:read"]);
      const make = async () => {
        const result = await createBroadcastDraftAs(db, maker, {
          name: "December news",
          senderId: s.sender.id,
          subject: "Hello",
          bodyText: "Hello.",
        });
        if (!result.ok) throw new Error("Setup failed.");
        const id = result.broadcast.id;
        const asked = await requestBroadcastSendAs(db, maker, { broadcastId: id });
        if (!asked.ok) throw new Error("Setup failed.");
        await decideApprovalAs(db, person(s.accountId), {
          approvalId: asked.approvalId,
          decision: "approve",
        });
        return { id, approvalId: asked.approvalId };
      };
      const first = await make();
      const second = await make();
      expect(await send(s, first.id)).toMatchObject({ ok: true });
      expect(await send(s, second.id)).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
      expect(await emailsOf(second.id)).toEqual([]);
      expect((await approvalOf(second.approvalId))?.usedAt).toBeNull();
    });
  });

  describe("the approval", () => {
    it("is needed: no approval, a pending one and a rejected one send nothing", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const none = await draft(s);
      expect(await send(s, none.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });

      const pending = await draft(s);
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: pending.id });
      if (!asked.ok) throw new Error("Setup failed.");
      expect(await send(s, pending.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });

      await decideApprovalAs(db, person(s.accountId), {
        approvalId: asked.approvalId,
        decision: "reject",
      });
      expect(await send(s, pending.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      for (const b of [none, pending]) {
        expect(await emailsOf(b.id)).toEqual([]);
        expect(await statusOf(b.id)).toBe("draft");
      }
    });

    it("is for one revision: an edit after the approval cannot send", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      const approvalId = await approved(s, b.id);
      const edited = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: b.id,
        subject: "A different subject",
      });
      expect(edited).toMatchObject({ ok: true, broadcast: { revision: 2 } });
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
    });

    it("is for one broadcast: the approval of another broadcast does not send this one", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const a = await draft(s);
      const b = await draft(s);
      await approved(s, a.id);
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
    });

    it("is used once: a second send of the same broadcast saves nothing more", async () => {
      const s = await setup();
      await people(s.accountId, 2);
      const b = await draft(s);
      await approved(s, b.id);
      expect(await send(s, b.id)).toMatchObject({ ok: true, recipients: 2 });
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_draft" },
      });
      expect(await emailsOf(b.id)).toHaveLength(2);
    });

    it("is used once when two sends run at the same time", async () => {
      const s = await setup();
      await people(s.accountId, 5);
      const b = await draft(s);
      await approved(s, b.id);
      const results = await Promise.all([send(s, b.id), send(s, b.id), send(s, b.id)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      for (const r of results.filter((x) => !x.ok)) {
        expect(r).toMatchObject({ ok: false, error: { code: "broadcast_not_draft" } });
      }
      expect(await emailsOf(b.id)).toHaveLength(5);
    });

    it("is the approval of the broadcast, and a person who approves does not send", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      await approved(s, b.id);
      // Approving only makes the send possible. Nothing is saved until the key sends.
      expect(await emailsOf(b.id)).toEqual([]);
      expect(await statusOf(b.id)).toBe("draft");
    });
  });

  describe("what stops a send, and gives the approval back", () => {
    it("stops a broadcast that is discarded", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      const approvalId = await approved(s, b.id);
      await discardBroadcastAs(db, s.key, { broadcastId: b.id });
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_draft", field: "id" },
      });
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
    });

    it("stops a sender whose domain is no longer verified", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      const approvalId = await approved(s, b.id);
      await db.update(domains).set({ status: "pending" }).where(eq(domains.id, s.domain.id));
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_verified", field: "senderId" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
      expect(await statusOf(b.id)).toBe("draft");
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
      // After the domain is verified again, the same approval sends.
      await db.update(domains).set({ status: "verified" }).where(eq(domains.id, s.domain.id));
      expect(await send(s, b.id)).toMatchObject({ ok: true });
    });

    it("stops while the marketing stream is paused, and a transactional pause does not stop it", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      const approvalId = await approved(s, b.id);
      await db
        .insert(streamPauses)
        .values({ accountId: s.accountId, stream: "transactional", reason: "bounce_rate" });
      await db
        .insert(streamPauses)
        .values({ accountId: s.accountId, stream: "marketing", reason: "complaint_rate" });
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "stream_paused" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
      // A lifted pause does not stop it.
      await db
        .update(streamPauses)
        .set({ liftedAt: new Date() })
        .where(eq(streamPauses.stream, "marketing"));
      expect(await send(s, b.id)).toMatchObject({ ok: true });
    });

    it("saves nothing and keeps the approval when nobody is left to send to", async () => {
      const s = await setup();
      const [one] = await people(s.accountId, 1);
      if (!one) throw new Error("Setup failed.");
      const b = await draft(s);
      const approvalId = await approved(s, b.id);
      // The person asked to be left out after the approval.
      await db.insert(suppressions).values({
        accountId: s.accountId,
        email: one.email,
        reason: "unsubscribe",
        scope: "marketing",
      });
      expect(await send(s, b.id)).toMatchObject({
        ok: false,
        error: { code: "broadcast_no_recipients" },
      });
      expect(await emailsOf(b.id)).toEqual([]);
      expect(await statusOf(b.id)).toBe("draft");
      expect((await approvalOf(approvalId))?.usedAt).toBeNull();
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      expect(entries.some((e) => e.action === "approval.used.broadcast_send")).toBe(false);
      expect(entries.some((e) => e.action === "broadcast.send_started")).toBe(false);
      // A new subscriber is enough: the same approval sends.
      await people(s.accountId, 1);
      expect(await send(s, b.id)).toMatchObject({ ok: true, recipients: 1 });
    });

    it("does not let a broadcast that is sending be changed or dropped", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      await approved(s, b.id);
      await send(s, b.id);
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, subject: "New" }),
      ).toMatchObject({ ok: false, error: { code: "broadcast_not_draft" } });
      expect(await discardBroadcastAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_draft" },
      });
      expect(await requestBroadcastSendAs(db, s.key, { broadcastId: b.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_draft" },
      });
      expect(await statusOf(b.id)).toBe("sending");
    });
  });

  describe("what a send leaves alone", () => {
    it("is not stopped by the pause of another account", async () => {
      const s = await setup();
      const other = await setup();
      await people(s.accountId, 1);
      await db
        .insert(streamPauses)
        .values({ accountId: other.accountId, stream: "marketing", reason: "complaint_rate" });
      const b = await draft(s);
      await approved(s, b.id);
      expect(await send(s, b.id)).toMatchObject({ ok: true, recipients: 1 });
    });

    it("changes only the broadcast that was sent, not another draft of the account", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const sent = await draft(s);
      const waiting = await draft(s);
      await approved(s, sent.id);
      await send(s, sent.id);
      expect(await statusOf(sent.id)).toBe("sending");
      expect(await statusOf(waiting.id)).toBe("draft");
    });

    it("gives back the revision that the person approved", async () => {
      const s = await setup();
      await people(s.accountId, 1);
      const b = await draft(s);
      await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, subject: "Second version" });
      await updateBroadcastDraftAs(db, s.key, { broadcastId: b.id, subject: "Third version" });
      await approved(s, b.id);
      const result = await send(s, b.id);
      expect(result).toMatchObject({ ok: true, revision: 3 });
      expect((await emailsOf(b.id))[0]?.subject).toBe("Third version");
    });

    it("skips a person who already has an email of this broadcast, and does not fail", async () => {
      const s = await setup();
      const [first, second] = await people(s.accountId, 2);
      if (!first || !second) throw new Error("Setup failed.");
      const b = await draft(s);
      await approved(s, b.id);
      // An email of this broadcast for the first person already exists.
      await db.insert(messages).values({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId: first.id,
        stream: "marketing",
        fromAddress: s.sender.fromEmail,
        subject: "Earlier",
        broadcastId: b.id,
      });
      const result = await send(s, b.id);
      expect(result).toMatchObject({ ok: true, recipients: 1 });
      const saved = await emailsOf(b.id);
      expect(saved).toHaveLength(2);
      expect(saved.filter((m) => m.contactId === first.id)).toHaveLength(1);
      expect(saved.filter((m) => m.contactId === second.id)).toHaveLength(1);
    });
  });
});
