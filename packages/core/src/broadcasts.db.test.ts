import {
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  approvalRequests,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  senderIdentities,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import {
  createBroadcastDraftAs,
  discardBroadcastAs,
  getBroadcastAs,
  listBroadcastsAs,
  MAX_BROADCAST_HTML_LENGTH,
  MAX_BROADCAST_NAME_LENGTH,
  MAX_BROADCAST_SUBJECT_LENGTH,
  MAX_BROADCAST_TEXT_LENGTH,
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

const WRITE: ApiKeyScope[] = ["broadcasts:write", "broadcasts:read"];

const bad: [string, Record<string, unknown>, string][] = [
  ["an empty name", { name: "   " }, "name"],
  ["a long name", { name: "x".repeat(MAX_BROADCAST_NAME_LENGTH + 1) }, "name"],
  ["a name with a line break", { name: "a\nb" }, "name"],
  ["a name that reads backwards", { name: "a\u202eb" }, "name"],
  ["an empty subject", { subject: " " }, "subject"],
  ["a long subject", { subject: "x".repeat(MAX_BROADCAST_SUBJECT_LENGTH + 1) }, "subject"],
  ["a subject with a line break", { subject: "Hi\r\nBcc: x" }, "subject"],
  ["a subject that reads backwards", { subject: "Hi\u2067" }, "subject"],
  ["an empty text", { bodyText: " \n " }, "bodyText"],
  ["a long text", { bodyText: "x".repeat(MAX_BROADCAST_TEXT_LENGTH + 1) }, "bodyText"],
  ["a text with a control character", { bodyText: "a\u0000b" }, "bodyText"],
  ["an empty HTML", { bodyHtml: " " }, "bodyHtml"],
  ["a long HTML", { bodyHtml: "x".repeat(MAX_BROADCAST_HTML_LENGTH + 1) }, "bodyHtml"],
  ["an HTML with a control character", { bodyHtml: "<p>\u0007</p>" }, "bodyHtml"],
];

describe("broadcast drafts", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  // An account with a verified domain, a sender on it and a key that can write and read drafts.
  async function setup(
    options: {
      scopes?: ApiKeyScope[];
      verified?: boolean;
      controls?: Record<string, unknown>;
    } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Broadcasts ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `bc${counter}-${run}.example.com`,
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
    const key = await makeKey(account.id, options.scopes ?? WRITE, options.controls);
    return { accountId: account.id, domain, sender, key };
  }

  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    controls: Record<string, unknown> = {},
  ): Promise<KeyCaller & { id: string }> {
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
    return { ...auth.caller, id: made.key.id };
  }

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  const draftInput = (senderId: string, extra: Record<string, unknown> = {}) => ({
    name: "December news",
    senderId,
    subject: "What is new in December",
    bodyText: "Hello. Here is the news.",
    ...extra,
  });

  async function makeDraft(
    s: Awaited<ReturnType<typeof setup>>,
    extra: Record<string, unknown> = {},
  ) {
    const result = await createBroadcastDraftAs(db, s.key, draftInput(s.sender.id, extra));
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return result.broadcast;
  }

  async function subscribe(accountId: string, n: number, tag: string) {
    const rows = Array.from({ length: n }, (_, i) => ({
      accountId,
      email: `${tag}${i}-${run}@example.org`,
      subscriptionStatus: "subscribed" as const,
    }));
    if (rows.length > 0) await db.insert(contacts).values(rows);
    return rows.map((row) => row.email);
  }

  const actions = async (accountId: string) =>
    (
      await db
        .select({ action: activityLogEntries.action })
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, accountId))
    )
      .map((row) => row.action)
      .filter((action) => action.startsWith("broadcast.") || action.startsWith("approval."))
      .sort();

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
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

  describe("createBroadcastDraftAs", () => {
    it("makes a draft, logs it, and trims the name and the subject", async () => {
      const s = await setup();
      const result = await createBroadcastDraftAs(
        db,
        s.key,
        draftInput(s.sender.id, { name: "  December news  ", subject: "  Hello  " }),
      );
      expect(result).toMatchObject({
        ok: true,
        created: true,
        broadcast: {
          name: "December news",
          senderId: s.sender.id,
          subject: "Hello",
          bodyText: "Hello. Here is the news.",
          bodyHtml: null,
          status: "draft",
          revision: 1,
        },
      });
      if (!result.ok) return;
      expect(result.broadcast.id).toMatch(/^bct_[0-9A-Za-z]{24}$/);
      expect(await actions(s.accountId)).toEqual(["broadcast.created"]);
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.accountId, s.accountId),
            eq(activityLogEntries.action, "broadcast.created"),
          ),
        );
      expect(entry).toMatchObject({ actorType: "key", actorId: s.key.id, targetType: "broadcast" });
      // The log names the draft by ID and holds none of its words.
      expect(JSON.stringify(entry)).not.toContain("December");
    });

    it("keeps the HTML and the line breaks of the text", async () => {
      const s = await setup();
      const draft = await makeDraft(s, {
        bodyText: "Line one\nLine two\tTabbed",
        bodyHtml: "<p>Hello</p>\n",
      });
      expect(draft).toMatchObject({
        bodyText: "Line one\nLine two\tTabbed",
        bodyHtml: "<p>Hello</p>\n",
      });
    });

    it("needs the broadcasts:write scope", async () => {
      const s = await setup({ scopes: ["broadcasts:read"] });
      const result = await createBroadcastDraftAs(db, s.key, draftInput(s.sender.id));
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("works with a sender that has an unverified domain: the check comes at the request", async () => {
      const s = await setup({ verified: false });
      expect(await createBroadcastDraftAs(db, s.key, draftInput(s.sender.id))).toMatchObject({
        ok: true,
      });
    });

    it("refuses a sender of another account and a sender that does not exist, the same way", async () => {
      const mine = await setup();
      const theirs = await setup();
      for (const senderId of [theirs.sender.id, "snd_000000000000000000000000", "nonsense"]) {
        const result = await createBroadcastDraftAs(db, mine.key, draftInput(senderId));
        expect(result).toMatchObject({
          ok: false,
          error: { code: "sender_not_found", field: "senderId" },
        });
      }
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, mine.accountId)),
      ).toEqual([]);
    });

    it.each(bad)("refuses %s", async (_label, extra, field) => {
      const s = await setup();
      const result = await createBroadcastDraftAs(db, s.key, draftInput(s.sender.id, extra));
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_broadcast", field } });
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("accepts the longest values", async () => {
      const s = await setup();
      const result = await createBroadcastDraftAs(
        db,
        s.key,
        draftInput(s.sender.id, {
          name: "n".repeat(MAX_BROADCAST_NAME_LENGTH),
          subject: "s".repeat(MAX_BROADCAST_SUBJECT_LENGTH),
          bodyText: "t".repeat(MAX_BROADCAST_TEXT_LENGTH),
          bodyHtml: "h".repeat(MAX_BROADCAST_HTML_LENGTH),
        }),
      );
      expect(result).toMatchObject({ ok: true });
    });

    it("gives the first draft again for the same Idempotency-Key, and no second row", async () => {
      const s = await setup();
      const first = await createBroadcastDraftAs(db, s.key, {
        ...draftInput(s.sender.id),
        idempotencyKey: "key-one",
      });
      const again = await createBroadcastDraftAs(db, s.key, {
        ...draftInput(s.sender.id, { subject: "Different" }),
        idempotencyKey: "key-one",
      });
      const other = await createBroadcastDraftAs(db, s.key, {
        ...draftInput(s.sender.id),
        idempotencyKey: "key-two",
      });
      expect(first).toMatchObject({ ok: true, created: true });
      expect(again).toMatchObject({ ok: true, created: false });
      expect(other).toMatchObject({ ok: true, created: true });
      if (!first.ok || !again.ok || !other.ok) return;
      expect(again.broadcast.id).toBe(first.broadcast.id);
      expect(again.broadcast.subject).toBe("What is new in December");
      expect(other.broadcast.id).not.toBe(first.broadcast.id);
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, s.accountId)),
      ).toHaveLength(2);
      expect((await actions(s.accountId)).filter((a) => a === "broadcast.created")).toHaveLength(2);
    });

    it("makes one draft when the same Idempotency-Key comes five times at once", async () => {
      const s = await setup();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          createBroadcastDraftAs(db, s.key, { ...draftInput(s.sender.id), idempotencyKey: "race" }),
        ),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(results.filter((r) => r.ok && r.created)).toHaveLength(1);
      expect(new Set(results.map((r) => (r.ok ? r.broadcast.id : ""))).size).toBe(1);
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, s.accountId)),
      ).toHaveLength(1);
    });

    it("keeps the same Idempotency-Key apart in two accounts", async () => {
      const a = await setup();
      const b = await setup();
      const one = await createBroadcastDraftAs(db, a.key, {
        ...draftInput(a.sender.id),
        idempotencyKey: "same",
      });
      const two = await createBroadcastDraftAs(db, b.key, {
        ...draftInput(b.sender.id),
        idempotencyKey: "same",
      });
      expect(one).toMatchObject({ ok: true, created: true });
      expect(two).toMatchObject({ ok: true, created: true });
    });

    it("is stopped by the daily limit of the key", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      expect(await createBroadcastDraftAs(db, s.key, draftInput(s.sender.id))).toMatchObject({
        ok: true,
      });
      expect(await createBroadcastDraftAs(db, s.key, draftInput(s.sender.id))).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });
  });

  describe("listBroadcastsAs and getBroadcastAs", () => {
    it("lists newest first without the words, and pages with a cursor", async () => {
      const s = await setup();
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) ids.push((await makeDraft(s, { name: `Draft ${i}` })).id);
      const first = await listBroadcastsAs(db, s.key, { limit: 2 });
      expect(first).toMatchObject({ ok: true });
      if (!first.ok) return;
      expect(first.broadcasts.map((b) => b.id)).toEqual([ids[2], ids[1]]);
      expect(first.nextCursor).not.toBeNull();
      expect(Object.keys(first.broadcasts[0] ?? {}).sort()).toEqual([
        "createdAt",
        "id",
        "listId",
        "name",
        "revision",
        "scheduleApproved",
        "scheduledFor",
        "segmentId",
        "senderId",
        "status",
        "subject",
        "updatedAt",
        // D-128: a new field, added on purpose.
        "wordsDeleted",
      ]);
      const second = await listBroadcastsAs(db, s.key, {
        limit: 2,
        cursor: first.nextCursor ?? "",
      });
      expect(second).toMatchObject({ ok: true, nextCursor: null });
      expect(second.ok && second.broadcasts.map((b) => b.id)).toEqual([ids[0]]);
    });

    it("filters by status and by time", async () => {
      const s = await setup();
      const keep = await makeDraft(s, { name: "Keep" });
      const drop = await makeDraft(s, { name: "Drop" });
      await discardBroadcastAs(db, s.key, { broadcastId: drop.id });
      const drafts = await listBroadcastsAs(db, s.key, { status: "draft" });
      expect(drafts.ok && drafts.broadcasts.map((b) => b.id)).toEqual([keep.id]);
      const discarded = await listBroadcastsAs(db, s.key, { status: "discarded" });
      expect(discarded.ok && discarded.broadcasts.map((b) => b.id)).toEqual([drop.id]);
      const future = await listBroadcastsAs(db, s.key, { since: new Date(Date.now() + 60_000) });
      expect(future.ok && future.broadcasts).toEqual([]);
      const past = await listBroadcastsAs(db, s.key, { until: new Date(Date.now() - 60_000) });
      expect(past.ok && past.broadcasts).toEqual([]);
    });

    it("shows only the drafts of the caller's account", async () => {
      const a = await setup();
      const b = await setup();
      const mine = await makeDraft(a);
      await makeDraft(b);
      const result = await listBroadcastsAs(db, a.key, {});
      expect(result.ok && result.broadcasts.map((x) => x.id)).toEqual([mine.id]);
    });

    it("refuses a cursor from another list", async () => {
      const s = await setup();
      const result = await listBroadcastsAs(db, s.key, { cursor: "bm9uc2Vuc2U" });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
    });

    it("reads one draft with its words, and answers the same for another account's draft", async () => {
      const a = await setup();
      const b = await setup();
      const draft = await makeDraft(a, { bodyHtml: "<p>Hi</p>" });
      const found = await getBroadcastAs(db, a.key, { broadcastId: draft.id });
      expect(found).toMatchObject({
        ok: true,
        broadcast: { id: draft.id, bodyText: "Hello. Here is the news.", bodyHtml: "<p>Hi</p>" },
      });
      for (const broadcastId of [draft.id, "bct_000000000000000000000000", "nonsense"]) {
        const result = await getBroadcastAs(db, b.key, { broadcastId });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "broadcast_not_found", field: "id" },
        });
      }
    });

    it("needs the broadcasts:read scope, and does not log a read", async () => {
      const s = await setup({ scopes: ["broadcasts:write"] });
      const draft = await makeDraft(s);
      expect(await listBroadcastsAs(db, s.key, {})).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      expect(await getBroadcastAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      const reader = await makeKey(s.accountId, ["broadcasts:read"]);
      const before = await actions(s.accountId);
      await listBroadcastsAs(db, reader, {});
      await getBroadcastAs(db, reader, { broadcastId: draft.id });
      expect(await actions(s.accountId)).toEqual(before);
    });
  });

  describe("updateBroadcastDraftAs", () => {
    it("changes the fields that are given, makes a new revision, and logs it", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.id,
        subject: "  New subject  ",
        bodyHtml: "<p>New</p>",
      });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        broadcast: {
          subject: "New subject",
          bodyHtml: "<p>New</p>",
          name: "December news",
          bodyText: "Hello. Here is the news.",
          revision: 2,
        },
      });
      expect(await actions(s.accountId)).toEqual(["broadcast.created", "broadcast.updated"]);
    });

    it("makes a new revision for a change of the name alone", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.id,
        name: " Renamed ",
      });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { name: "Renamed", revision: 2, subject: draft.subject },
      });
    });

    it("takes the HTML away with null", async () => {
      const s = await setup();
      const draft = await makeDraft(s, { bodyHtml: "<p>Hi</p>" });
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.id,
        bodyHtml: null,
      });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { bodyHtml: null, revision: 2 },
      });
    });

    it("changes the sender to another sender of the same account", async () => {
      const s = await setup();
      const [other] = await db
        .insert(senderIdentities)
        .values({
          accountId: s.accountId,
          domainId: s.domain.id,
          fromEmail: `other@${s.domain.name}`,
          fromName: "Other",
        })
        .returning();
      if (!other) throw new Error("Setup failed.");
      const draft = await makeDraft(s);
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.id,
        senderId: other.id,
      });
      expect(result).toMatchObject({ ok: true, changed: true, broadcast: { senderId: other.id } });
    });

    it("refuses a sender of another account, and changes nothing", async () => {
      const a = await setup();
      const b = await setup();
      const draft = await makeDraft(a);
      for (const senderId of [b.sender.id, "snd_000000000000000000000000", "nonsense"]) {
        const result = await updateBroadcastDraftAs(db, a.key, { broadcastId: draft.id, senderId });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "sender_not_found", field: "senderId" },
        });
      }
      const after = await getBroadcastAs(db, a.key, { broadcastId: draft.id });
      expect(after).toMatchObject({ ok: true, broadcast: { senderId: a.sender.id, revision: 1 } });
    });

    it("writes nothing, logs nothing and keeps the revision when nothing is different", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.id,
        name: draft.name,
        subject: ` ${draft.subject} `,
        bodyText: draft.bodyText,
        bodyHtml: null,
        senderId: draft.senderId,
      });
      expect(result).toMatchObject({ ok: true, changed: false, broadcast: { revision: 1 } });
      expect(await actions(s.accountId)).toEqual(["broadcast.created"]);
    });

    it("refuses an empty change", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      expect(await updateBroadcastDraftAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast" },
      });
    });

    it.each(bad.slice(0, 14))("refuses %s, and changes nothing", async (_label, extra) => {
      const s = await setup();
      const draft = await makeDraft(s);
      const { name, subject, bodyText, bodyHtml } = extra as Record<string, string>;
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.id,
        name,
        subject,
        bodyText,
        bodyHtml,
      });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_broadcast" } });
      expect(await getBroadcastAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: true,
        broadcast: { revision: 1, subject: draft.subject },
      });
    });

    it("refuses a discarded broadcast", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      await discardBroadcastAs(db, s.key, { broadcastId: draft.id });
      const result = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: draft.id,
        subject: "New",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "broadcast_not_draft" } });
    });

    it("answers broadcast_not_found for another account's draft and a bad ID", async () => {
      const a = await setup();
      const b = await setup();
      const draft = await makeDraft(a);
      for (const broadcastId of [draft.id, "nonsense"]) {
        const result = await updateBroadcastDraftAs(db, b.key, { broadcastId, subject: "New" });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "broadcast_not_found", field: "id" },
        });
      }
      expect(await getBroadcastAs(db, a.key, { broadcastId: draft.id })).toMatchObject({
        ok: true,
        broadcast: { revision: 1 },
      });
    });

    it("needs the broadcasts:write scope", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const reader = await makeKey(s.accountId, ["broadcasts:read"]);
      expect(
        await updateBroadcastDraftAs(db, reader, { broadcastId: draft.id, subject: "x" }),
      ).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });

    it("counts each revision once when two edits come at once", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const results = await Promise.all([
        updateBroadcastDraftAs(db, s.key, { broadcastId: draft.id, subject: "First" }),
        updateBroadcastDraftAs(db, s.key, { broadcastId: draft.id, bodyText: "Second" }),
      ]);
      expect(results.every((r) => r.ok && r.changed)).toBe(true);
      expect(await getBroadcastAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: true,
        broadcast: { revision: 3, subject: "First", bodyText: "Second" },
      });
    });

    it("is stopped by the daily limit of the key", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      const draft = await makeDraft(s);
      expect(
        await updateBroadcastDraftAs(db, s.key, { broadcastId: draft.id, subject: "x" }),
      ).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });
  });

  describe("discardBroadcastAs", () => {
    it("discards a draft, keeps the row, logs it, and is safe to repeat", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const first = await discardBroadcastAs(db, s.key, { broadcastId: draft.id });
      const again = await discardBroadcastAs(db, s.key, { broadcastId: draft.id });
      expect(first).toMatchObject({ ok: true, changed: true, broadcast: { status: "discarded" } });
      expect(again).toMatchObject({ ok: true, changed: false, broadcast: { status: "discarded" } });
      expect(await db.select().from(broadcasts).where(eq(broadcasts.id, draft.id))).toHaveLength(1);
      expect(await actions(s.accountId)).toEqual(["broadcast.created", "broadcast.discarded"]);
    });

    it("answers broadcast_not_found for another account's draft, and leaves it a draft", async () => {
      const a = await setup();
      const b = await setup();
      const draft = await makeDraft(a);
      for (const broadcastId of [draft.id, "nonsense"]) {
        expect(await discardBroadcastAs(db, b.key, { broadcastId })).toMatchObject({
          ok: false,
          error: { code: "broadcast_not_found" },
        });
      }
      expect(await getBroadcastAs(db, a.key, { broadcastId: draft.id })).toMatchObject({
        ok: true,
        broadcast: { status: "draft" },
      });
    });

    it("needs the broadcasts:write scope", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const reader = await makeKey(s.accountId, ["broadcasts:read"]);
      expect(await discardBroadcastAs(db, reader, { broadcastId: draft.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });
  });

  describe("requestBroadcastSendAs", () => {
    it("saves one request for one revision, and sends nothing", async () => {
      const s = await setup();
      await subscribe(s.accountId, 3, "p");
      const draft = await makeDraft(s);
      const result = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      expect(result).toMatchObject({
        ok: true,
        created: true,
        approvalStatus: "pending",
        recipients: 3,
        broadcast: { id: draft.id, revision: 1, status: "draft" },
      });
      const requests = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        kind: "broadcast_send",
        status: "pending",
        subjectType: "broadcast",
        subjectId: `${draft.id}.r1`,
        requestedByType: "key",
        requestedById: s.key.id,
        usedAt: null,
      });
      expect(requests[0]?.summary).toBe(
        'Send the broadcast "December news" (version 1) to 3 people who opted in.',
      );
      expect(requests[0]?.summary).not.toContain("@");
      expect(await getBroadcastAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: true,
        broadcast: { status: "draft" },
      });
    });

    it("says person for one recipient", async () => {
      const s = await setup();
      await subscribe(s.accountId, 1, "p");
      const draft = await makeDraft(s);
      await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(request?.summary).toContain("to 1 person who opted in");
    });

    it("gives the same request when asked again for the same revision", async () => {
      const s = await setup();
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      const first = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      const again = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      expect(first).toMatchObject({ ok: true, created: true });
      expect(again).toMatchObject({ ok: true, created: false });
      expect(first.ok && again.ok && again.approvalId).toBe(first.ok && first.approvalId);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toHaveLength(1);
    });

    it("needs a new request after an edit: an approval is for one revision", async () => {
      const s = await setup();
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      const first = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      if (!first.ok) throw new Error("Setup failed.");
      await decideApprovalAs(db, person(s.accountId), {
        approvalId: first.approvalId,
        decision: "approve",
      });
      await updateBroadcastDraftAs(db, s.key, { broadcastId: draft.id, bodyText: "Other words." });
      const second = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      expect(second).toMatchObject({
        ok: true,
        created: true,
        approvalStatus: "pending",
        broadcast: { revision: 2 },
      });
      expect(second.ok && second.approvalId).not.toBe(first.approvalId);
      const requests = await db
        .select({ subjectId: approvalRequests.subjectId, status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(requests.map((r) => `${r.subjectId} ${r.status}`).sort()).toEqual([
        `${draft.id}.r1 approved`,
        `${draft.id}.r2 pending`,
      ]);
    });

    it("counts only people who opted in and are not suppressed", async () => {
      const s = await setup();
      const emails = await subscribe(s.accountId, 5, "p");
      await db.insert(contacts).values([
        { accountId: s.accountId, email: `never-${run}@example.org` },
        {
          accountId: s.accountId,
          email: `gone-${run}@example.org`,
          subscriptionStatus: "unsubscribed",
        },
      ]);
      await db.insert(suppressions).values([
        {
          accountId: s.accountId,
          email: emails[0] ?? "",
          reason: "unsubscribe",
          scope: "marketing",
        },
        { accountId: s.accountId, email: emails[1] ?? "", reason: "bounce", scope: "all" },
        { accountId: s.accountId, email: emails[2] ?? "", reason: "complaint", scope: "all" },
      ]);
      const other = await setup();
      await subscribe(other.accountId, 4, "q");
      const draft = await makeDraft(s);
      const result = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      expect(result).toMatchObject({ ok: true, recipients: 2 });
    });

    it("refuses when nobody can receive it", async () => {
      const s = await setup();
      await db
        .insert(contacts)
        .values({ accountId: s.accountId, email: `never-${run}@example.org` });
      const draft = await makeDraft(s);
      const result = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      expect(result).toMatchObject({ ok: false, error: { code: "broadcast_no_recipients" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("refuses when the domain of the sender is not verified, and names the sender", async () => {
      const s = await setup({ verified: false });
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      const result = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_verified", field: "senderId" },
      });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("refuses a domain that was removed", async () => {
      const s = await setup();
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      await db.update(domains).set({ status: "removed" }).where(eq(domains.id, s.domain.id));
      expect(await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_verified" },
      });
    });

    it("refuses a discarded broadcast", async () => {
      const s = await setup();
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      await discardBroadcastAs(db, s.key, { broadcastId: draft.id });
      expect(await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: false,
        error: { code: "broadcast_not_draft" },
      });
    });

    it("refuses a key in the mode blocked, and saves no request", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      const result = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      expect(result).toMatchObject({ ok: false, error: { code: "approval_required" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("answers broadcast_not_found for another account's draft", async () => {
      const a = await setup();
      const b = await setup();
      await subscribe(b.accountId, 2, "p");
      const draft = await makeDraft(a);
      for (const broadcastId of [draft.id, "nonsense"]) {
        expect(await requestBroadcastSendAs(db, b.key, { broadcastId })).toMatchObject({
          ok: false,
          error: { code: "broadcast_not_found" },
        });
      }
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, b.accountId)),
      ).toEqual([]);
    });

    it("needs the broadcasts:write scope", async () => {
      const s = await setup();
      const draft = await makeDraft(s);
      const reader = await makeKey(s.accountId, ["broadcasts:read"]);
      expect(await requestBroadcastSendAs(db, reader, { broadcastId: draft.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });

    it("never queues, sends or changes the status of anything: a draft stays a draft after approval", async () => {
      const s = await setup();
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id });
      if (!asked.ok) throw new Error("Setup failed.");
      await decideApprovalAs(db, person(s.accountId), {
        approvalId: asked.approvalId,
        decision: "approve",
      });
      expect(await getBroadcastAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: true,
        broadcast: { status: "draft", revision: 1 },
      });
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(request).toMatchObject({ status: "approved", usedAt: null });
    });

    it("is stopped by the daily limit of the key", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      await subscribe(s.accountId, 2, "p");
      const draft = await makeDraft(s);
      expect(await requestBroadcastSendAs(db, s.key, { broadcastId: draft.id })).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });
  });
});
