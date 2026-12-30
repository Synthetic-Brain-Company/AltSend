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
} from "@altsend/db";
import { previewFooter } from "@altsend/email";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { copyName, duplicateBroadcastAs, previewBroadcastAs } from "./broadcast-tools.js";
import { listBroadcastsAs } from "./broadcasts.js";
import { listContactListsAs } from "./lists.js";

// Copy a broadcast, preview a broadcast, the lists of one contact and the new broadcast filters
// (D-116). Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["broadcasts:write", "broadcasts:read", "contacts:read", "lists:read"];
const MISSING_BROADCAST = "bct_000000000000000000000000";
const MISSING_CONTACT = "ctc_000000000000000000000000";

describe("broadcast tools (D-116)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 8);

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

  async function setup(
    options: {
      scopes?: ApiKeyScope[];
      controls?: Record<string, unknown>;
      domainStatus?: "verified" | "pending";
    } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Tools ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `bt${counter}-${run}.example.com`,
        status: options.domainStatus ?? "verified",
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
    const [other] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `team@${domain.name}`,
        fromName: "Example Team",
      })
      .returning();
    if (!sender || !other) throw new Error("Setup failed.");
    const key = await makeKey(account.id, options.scopes ?? ALL, options.controls);
    return { accountId: account.id, domain, sender, other, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function makeList(s: Setup, name: string) {
    const [row] = await db.insert(lists).values({ accountId: s.accountId, name }).returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function broadcast(s: Setup, changes: Partial<typeof broadcasts.$inferInsert> = {}) {
    const [row] = await db
      .insert(broadcasts)
      .values({
        accountId: s.accountId,
        name: "December news",
        senderId: s.sender.id,
        subject: "What is new in December",
        bodyText: "Hello. Here is the news.",
        ...changes,
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function contact(s: Setup, label: string) {
    const [row] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `${label}-${++counter}-${run}@example.org`,
        subscriptionStatus: "subscribed",
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  // A database that fails on any read, to show that an ID that cannot be ours never reaches it.
  const unreadable = new Proxy(db, {
    get(target, prop) {
      if (prop === "select" || prop === "transaction") {
        throw new Error("The database must not be read.");
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const broadcastsOf = (accountId: string) =>
    db.select().from(broadcasts).where(eq(broadcasts.accountId, accountId));
  const approvalsOf = (accountId: string) =>
    db.select().from(approvalRequests).where(eq(approvalRequests.accountId, accountId));

  afterAll(async () => {
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
    await db.delete(lists).where(inArray(lists.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  describe("copying a broadcast", () => {
    it("makes a new draft with the same sender, subject, text, HTML and list", async () => {
      const s = await setup();
      const list = await makeList(s, `Customers ${run}`);
      const source = await broadcast(s, {
        subject: "Subject line",
        bodyText: "Plain words.",
        bodyHtml: "<p>Html words.</p>",
        listId: list.id,
        senderId: s.other.id,
      });
      const result = await duplicateBroadcastAs(db, s.key, { broadcastId: source.id });
      if (!result.ok) throw new Error("The copy failed.");
      expect(result.created).toBe(true);
      expect(result.broadcast).toMatchObject({
        name: "December news (copy)",
        senderId: s.other.id,
        subject: "Subject line",
        bodyText: "Plain words.",
        bodyHtml: "<p>Html words.</p>",
        listId: list.id,
        status: "draft",
        revision: 1,
      });
      expect(result.broadcast.id).not.toBe(source.id);
      const rows = await broadcastsOf(s.accountId);
      expect(rows).toHaveLength(2);
      // The source did not change.
      expect(rows.find((r) => r.id === source.id)).toMatchObject({
        name: "December news",
        revision: source.revision,
        status: "draft",
      });
    });

    it("logs one entry by the key with the new ID only", async () => {
      const s = await setup();
      const source = await broadcast(s);
      const result = await duplicateBroadcastAs(db, s.key, { broadcastId: source.id });
      if (!result.ok) throw new Error("The copy failed.");
      const entries = (await logOf(s.accountId)).filter((e) => e.action === "broadcast.duplicated");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "broadcast",
        targetId: result.broadcast.id,
      });
      expect(JSON.stringify(entries[0])).not.toMatch(/@|December|Hello/);
    });

    it("cuts a long name so that the copy still fits the name limit", async () => {
      const s = await setup();
      expect(copyName("A".repeat(100)).length).toBe(100);
      expect(copyName("A".repeat(100)).endsWith(" (copy)")).toBe(true);
      expect(copyName("Short")).toBe("Short (copy)");
      const source = await broadcast(s, { name: "B".repeat(100) });
      const result = await duplicateBroadcastAs(db, s.key, { broadcastId: source.id });
      expect(result.ok && result.broadcast.name.length).toBe(100);
    });

    it("copies a broadcast of any status as a draft, and makes no approval", async () => {
      const s = await setup();
      for (const status of ["draft", "discarded", "sending", "sent", "cancelled"] as const) {
        const source = await broadcast(s, { status });
        const result = await duplicateBroadcastAs(db, s.key, { broadcastId: source.id });
        expect(result.ok && result.broadcast.status, status).toBe("draft");
      }
      expect(await approvalsOf(s.accountId)).toEqual([]);
    });

    it("makes no email, and does not touch the emails of the source", async () => {
      const s = await setup();
      const source = await broadcast(s, { status: "sending" });
      const person = await contact(s, "reader");
      await db.insert(messages).values({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId: person.id,
        stream: "marketing",
        fromAddress: s.sender.fromEmail,
        subject: "Example",
        broadcastId: source.id,
      });
      await duplicateBroadcastAs(db, s.key, { broadcastId: source.id });
      const rows = await db.select().from(messages).where(eq(messages.accountId, s.accountId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "queued", broadcastId: source.id });
    });

    it("gives the first copy again for the same Idempotency-Key, also at the same moment", async () => {
      const s = await setup();
      const source = await broadcast(s);
      const key = `copy-${run}-${counter}`;
      const first = await duplicateBroadcastAs(db, s.key, {
        broadcastId: source.id,
        idempotencyKey: key,
      });
      const again = await duplicateBroadcastAs(db, s.key, {
        broadcastId: source.id,
        idempotencyKey: key,
      });
      if (!first.ok || !again.ok) throw new Error("The copy failed.");
      expect(first.created).toBe(true);
      expect(again.created).toBe(false);
      expect(again.broadcast.id).toBe(first.broadcast.id);
      const raced = await Promise.all(
        [1, 2, 3].map(() =>
          duplicateBroadcastAs(db, s.key, {
            broadcastId: source.id,
            idempotencyKey: `race-${key}`,
          }),
        ),
      );
      const ids = new Set(raced.map((r) => (r.ok ? r.broadcast.id : "failed")));
      expect(ids.size).toBe(1);
      expect(raced.filter((r) => r.ok && r.created)).toHaveLength(1);
      // The source, one copy by the first key and one copy by the second key.
      expect(await broadcastsOf(s.accountId)).toHaveLength(3);
    });

    it("gives the same answer for an unknown ID, a bad ID and a broadcast of another account", async () => {
      const mine = await setup();
      const theirs = await setup();
      const foreign = await broadcast(theirs);
      for (const broadcastId of [MISSING_BROADCAST, "nope", foreign.id]) {
        const result = await duplicateBroadcastAs(db, mine.key, { broadcastId });
        expect(!result.ok && result.error).toMatchObject({
          code: "broadcast_not_found",
          field: "id",
        });
      }
      expect(await broadcastsOf(mine.accountId)).toEqual([]);
      expect(await broadcastsOf(theirs.accountId)).toHaveLength(1);
    });

    it("needs the broadcasts:write scope, and the daily limit counts it", async () => {
      const reader = await setup({ scopes: ["broadcasts:read"] });
      const source = await broadcast(reader);
      const refused = await duplicateBroadcastAs(db, reader.key, { broadcastId: source.id });
      expect(!refused.ok && refused.error.code).toBe("missing_scope");
      expect(await broadcastsOf(reader.accountId)).toHaveLength(1);

      const limited = await setup({ controls: { dailyWriteLimit: 1 } });
      const b = await broadcast(limited);
      const first = await duplicateBroadcastAs(db, limited.key, { broadcastId: b.id });
      expect(first.ok).toBe(true);
      const second = await duplicateBroadcastAs(db, limited.key, { broadcastId: b.id });
      expect(!second.ok && second.error.code).toBe("key_limit_reached");
      expect(await broadcastsOf(limited.accountId)).toHaveLength(2);
    });

    it("works for a key that cannot ask for approval, because a draft sends nothing", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      const source = await broadcast(s);
      const result = await duplicateBroadcastAs(db, s.key, { broadcastId: source.id });
      expect(result.ok && result.created).toBe(true);
    });
  });

  describe("previewing a broadcast", () => {
    it("shows who it is from, the subject, the words, the status and the revision", async () => {
      const s = await setup();
      const source = await broadcast(s, {
        subject: "Subject line",
        bodyText: "Plain words.",
        bodyHtml: "<p>Html words.</p>",
        revision: 4,
      });
      const result = await previewBroadcastAs(db, s.key, { broadcastId: source.id });
      expect(result).toEqual({
        ok: true,
        preview: {
          id: source.id,
          status: "draft",
          revision: 4,
          from: { name: "Example News", address: s.sender.fromEmail },
          subject: "Subject line",
          text: "Plain words.",
          html: "<p>Html words.</p>",
          footer: { text: previewFooter().text, html: previewFooter().html },
          senderDomainVerified: true,
          problems: [],
        },
      });
    });

    it("shows the footer of every email, with a placeholder for the link, and no HTML footer for a text-only broadcast", async () => {
      const s = await setup();
      const withHtml = await broadcast(s, { bodyHtml: "<p>Html words.</p>" });
      const textOnly = await broadcast(s, { bodyHtml: null });
      const a = await previewBroadcastAs(db, s.key, { broadcastId: withHtml.id });
      const b = await previewBroadcastAs(db, s.key, { broadcastId: textOnly.id });
      expect(a.ok && a.preview.footer.text).toContain("[unsubscribe link]");
      expect(a.ok && a.preview.footer.html).toContain("[unsubscribe link]");
      expect(b.ok && b.preview.footer.text).toContain("[unsubscribe link]");
      expect(b.ok && b.preview.footer.html).toBeNull();
      // The footer is not in the saved words.
      expect(a.ok && a.preview.text).not.toContain("unsubscribe");
      expect(a.ok && a.preview.html).not.toContain("unsubscribe");
    });

    it("says when the domain of the sender is not verified", async () => {
      const s = await setup({ domainStatus: "pending" });
      const source = await broadcast(s);
      const result = await previewBroadcastAs(db, s.key, { broadcastId: source.id });
      expect(result.ok && result.preview.senderDomainVerified).toBe(false);
      expect(result.ok && result.preview.problems).toEqual([]);
    });

    it("says why the email could not be built, with a code and a field and none of the words", async () => {
      const s = await setup();
      const bad = await broadcast(s, { subject: "Line one\r\nBcc: someone@example.org" });
      const result = await previewBroadcastAs(db, s.key, { broadcastId: bad.id });
      if (!result.ok) throw new Error("The preview failed.");
      expect(result.preview.problems).toHaveLength(1);
      expect(result.preview.problems[0]).toMatchObject({
        code: "invalid_subject",
        field: "subject",
      });
      expect(result.preview.problems[0]?.message).not.toMatch(/Bcc|someone@|Here is the news/);
    });

    it("works for any status, and changes and writes nothing", async () => {
      const s = await setup();
      const logBefore = (await logOf(s.accountId)).length;
      const before = await Promise.all(
        (["draft", "discarded", "sending", "sent", "cancelled"] as const).map((status) =>
          broadcast(s, { status }),
        ),
      );
      for (const row of before) {
        const result = await previewBroadcastAs(db, s.key, { broadcastId: row.id });
        expect(result.ok && result.preview.status).toBe(row.status);
      }
      expect(await broadcastsOf(s.accountId)).toEqual(
        expect.arrayContaining(before.map((row) => expect.objectContaining(row))),
      );
      expect(await logOf(s.accountId)).toHaveLength(logBefore);
      expect(await approvalsOf(s.accountId)).toEqual([]);
      expect(await db.select().from(messages).where(eq(messages.accountId, s.accountId))).toEqual(
        [],
      );
    });

    it("does not read the database for an ID that cannot be ours", async () => {
      const s = await setup();
      for (const broadcastId of ["nope", "bct_short", `bct_${"a".repeat(25)}`]) {
        const result = await previewBroadcastAs(unreadable, s.key, { broadcastId });
        expect(!result.ok && result.error.code).toBe("broadcast_not_found");
      }
    });

    it("needs broadcasts:read, and gives one answer for an unknown, a bad and a foreign ID", async () => {
      const mine = await setup();
      const theirs = await setup();
      const foreign = await broadcast(theirs);
      const noScope = await setup({ scopes: ["broadcasts:write"] });
      const own = await broadcast(noScope);
      const refused = await previewBroadcastAs(db, noScope.key, { broadcastId: own.id });
      expect(!refused.ok && refused.error.code).toBe("missing_scope");
      for (const broadcastId of [MISSING_BROADCAST, "nope", foreign.id]) {
        const result = await previewBroadcastAs(db, mine.key, { broadcastId });
        expect(!result.ok && result.error).toMatchObject({
          code: "broadcast_not_found",
          field: "id",
        });
      }
    });
  });

  describe("the lists of one contact", () => {
    it("shows the lists, newest link first, with the member counts and no address", async () => {
      const s = await setup();
      const person = await contact(s, "member");
      const stranger = await contact(s, "stranger");
      const old = await makeList(s, `Old ${run}`);
      const recent = await makeList(s, `Recent ${run}`);
      const without = await makeList(s, `Without ${run}`);
      await db.insert(listMembers).values([
        {
          accountId: s.accountId,
          listId: old.id,
          contactId: person.id,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
        {
          accountId: s.accountId,
          listId: recent.id,
          contactId: person.id,
          createdAt: new Date("2026-02-01T00:00:00Z"),
        },
        { accountId: s.accountId, listId: recent.id, contactId: stranger.id },
        { accountId: s.accountId, listId: without.id, contactId: stranger.id },
      ]);
      const result = await listContactListsAs(db, s.key, { contactId: person.id });
      if (!result.ok) throw new Error("The read failed.");
      expect(result.lists.map((l) => [l.id, l.memberCount])).toEqual([
        [recent.id, 2],
        [old.id, 1],
      ]);
      expect(result.nextCursor).toBeNull();
      expect(JSON.stringify(result)).not.toMatch(/@/);
    });

    it("pages with a cursor, and a contact on no list gets an empty page", async () => {
      const s = await setup();
      const person = await contact(s, "paged");
      const made = [];
      for (let i = 0; i < 3; i++) {
        const list = await makeList(s, `Paged ${i} ${run}`);
        made.push(list.id);
        await db.insert(listMembers).values({
          accountId: s.accountId,
          listId: list.id,
          contactId: person.id,
          createdAt: new Date(`2026-03-0${i + 1}T00:00:00Z`),
        });
      }
      const page1 = await listContactListsAs(db, s.key, { contactId: person.id, limit: 2 });
      if (!page1.ok || page1.nextCursor === null) throw new Error("No first page.");
      expect(page1.lists.map((l) => l.id)).toEqual([made[2], made[1]]);
      const page2 = await listContactListsAs(db, s.key, {
        contactId: person.id,
        limit: 2,
        cursor: page1.nextCursor,
      });
      expect(page2.ok && page2.lists.map((l) => l.id)).toEqual([made[0]]);
      expect(page2.ok && page2.nextCursor).toBeNull();
      const alone = await contact(s, "alone");
      expect(await listContactListsAs(db, s.key, { contactId: alone.id })).toEqual({
        ok: true,
        lists: [],
        nextCursor: null,
      });
      const bad = await listContactListsAs(db, s.key, { contactId: person.id, cursor: "not-one" });
      expect(bad.ok).toBe(false);
    });

    it("gives no cursor when the last page is exactly full", async () => {
      const s = await setup();
      const person = await contact(s, "exact");
      for (let i = 0; i < 2; i++) {
        const list = await makeList(s, `Exact ${i} ${run}`);
        await db
          .insert(listMembers)
          .values({ accountId: s.accountId, listId: list.id, contactId: person.id });
      }
      const page = await listContactListsAs(db, s.key, { contactId: person.id, limit: 2 });
      expect(page.ok && page.lists).toHaveLength(2);
      expect(page.ok && page.nextCursor).toBeNull();
    });

    it("does not read the database for an ID that cannot be a contact", async () => {
      const s = await setup();
      for (const contactId of ["nope", "ctc_short", `ctc_${"a".repeat(25)}`]) {
        const result = await listContactListsAs(unreadable, s.key, { contactId });
        expect(!result.ok && result.error.code).toBe("contact_not_found");
      }
    });

    it("gives one answer for an unknown, a bad and a foreign contact", async () => {
      const mine = await setup();
      const theirs = await setup();
      const foreign = await contact(theirs, "foreign");
      for (const contactId of [MISSING_CONTACT, "nope", foreign.id]) {
        const result = await listContactListsAs(db, mine.key, { contactId });
        expect(!result.ok && result.error).toMatchObject({
          code: "contact_not_found",
          field: "id",
        });
      }
    });

    it("needs both contacts:read and lists:read, and never shows a list of another account", async () => {
      const s = await setup();
      const person = await contact(s, "scoped");
      const noContacts = await makeKey(s.accountId, ["lists:read"]);
      const noLists = await makeKey(s.accountId, ["contacts:read"]);
      const a = await listContactListsAs(db, noContacts, { contactId: person.id });
      const b = await listContactListsAs(db, noLists, { contactId: person.id });
      expect(!a.ok && a.error.code).toBe("missing_scope");
      expect(!b.ok && b.error.code).toBe("missing_scope");
      expect(!a.ok && a.error.message).toMatch(/contacts:read/);
      expect(!b.ok && b.error.message).toMatch(/lists:read/);
    });
  });

  describe("the sender and list filters on the broadcast list", () => {
    it("shows only the broadcasts of one sender, of one list, and of both", async () => {
      const s = await setup();
      const list = await makeList(s, `Filter ${run}`);
      const a = await broadcast(s, { senderId: s.sender.id });
      const b = await broadcast(s, { senderId: s.other.id, listId: list.id });
      const c = await broadcast(s, { senderId: s.sender.id, listId: list.id });
      const d = await broadcast(s, { senderId: s.other.id, status: "sent" });
      const ids = async (input: Parameters<typeof listBroadcastsAs>[2]) => {
        const result = await listBroadcastsAs(db, s.key, input);
        if (!result.ok) throw new Error("The list failed.");
        return result.broadcasts.map((row) => row.id).sort();
      };
      expect(await ids({})).toEqual([a.id, b.id, c.id, d.id].sort());
      expect(await ids({ senderId: s.other.id })).toEqual([b.id, d.id].sort());
      expect(await ids({ listId: list.id })).toEqual([b.id, c.id].sort());
      expect(await ids({ senderId: s.other.id, listId: list.id })).toEqual([b.id]);
      expect(await ids({ senderId: s.other.id, status: "sent" })).toEqual([d.id]);
    });

    it("gives an empty page for a sender or a list of another account, or one that is not there", async () => {
      const mine = await setup();
      const theirs = await setup();
      const theirList = await makeList(theirs, `Foreign ${run}`);
      await broadcast(mine);
      await broadcast(theirs, { listId: theirList.id });
      for (const input of [
        { senderId: theirs.sender.id },
        { listId: theirList.id },
        { senderId: "snd_000000000000000000000000" },
        { listId: "lst_000000000000000000000000" },
      ]) {
        expect(await listBroadcastsAs(db, mine.key, input)).toEqual({
          ok: true,
          broadcasts: [],
          nextCursor: null,
        });
      }
    });
  });
});
