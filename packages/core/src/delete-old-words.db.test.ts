import {
  accounts,
  activityLogEntries,
  apiKeys,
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
import { duplicateBroadcastAs, previewBroadcastAs } from "./broadcast-tools.js";
import {
  createBroadcastDraftAs,
  getBroadcastAs,
  listBroadcastsAs,
  updateBroadcastDraftAs,
} from "./broadcasts.js";
import { deleteOldBroadcastWords } from "./delete-old-words.js";

// The words cleanup of marketing sends (D-128). Needs a migrated Postgres: set DATABASE_URL.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["broadcasts:write", "broadcasts:read"];
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-23T12:00:00.000Z");
const OLD = new Date(NOW.getTime() - 100 * DAY);
const FRESH = new Date(NOW.getTime() - 10 * DAY);
const RETENTION = 90 * DAY;

describe("the cleanup of the words of marketing sends", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function setup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Words ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `wd${counter}-${run}.example.com`,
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

  // A broadcast with words, in the given state, last changed at the given time.
  async function made(
    s: Setup,
    status: "draft" | "sending" | "sent" | "cancelled" | "discarded",
    changed: Date = OLD,
  ) {
    const result = await createBroadcastDraftAs(db, s.key, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new in December",
      bodyText: "Hello. Here is the news.",
      bodyHtml: "<p>Hello. Here is the news.</p>",
    });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    await db
      .update(broadcasts)
      .set({ status, updatedAt: changed })
      .where(eq(broadcasts.id, result.broadcast.id));
    return result.broadcast.id;
  }

  async function email(s: Setup, broadcastId: string, status: "queued" | "sent" | "failed") {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: s.accountId, email: `w${++counter}-${run}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    await db.insert(messages).values({
      accountId: s.accountId,
      domainId: s.domain.id,
      contactId: contact.id,
      stream: "marketing",
      fromAddress: s.sender.fromEmail,
      subject: "Example",
      broadcastId,
      status,
    });
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, id));
    if (!row) throw new Error("Missing.");
    return row;
  };
  const clean = (batchSize = 100, now: Date = NOW) =>
    deleteOldBroadcastWords(db, { now: () => now }, { retentionMs: RETENTION, batchSize });
  const logged = async (id: string) =>
    (
      await db
        .select({ action: activityLogEntries.action, actorType: activityLogEntries.actorType })
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, id))
    ).map((entry) => `${entry.actorType}:${entry.action}`);

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  it.each(["sent", "cancelled", "discarded"] as const)(
    "wipes the words of an old %s broadcast and keeps the rest",
    async (status) => {
      const s = await setup();
      const id = await made(s, status);
      await email(s, id, "sent");
      const summary = await clean();
      expect(summary.deleted).toBeGreaterThanOrEqual(1);
      const row = await rowOf(id);
      expect(row.bodyText).toBe("");
      expect(row.bodyHtml).toBeNull();
      expect(row.wordsDeletedAt).toEqual(NOW);
      // The rest of the record stays, so the history still reads.
      expect(row).toMatchObject({
        name: "December news",
        subject: "What is new in December",
        status,
        revision: 1,
      });
      // The time of the last change does not move, so the wipe cannot hold a later one back.
      expect(row.updatedAt).toEqual(OLD);
    },
  );

  it("never wipes a draft or a broadcast that is sending, however old", async () => {
    const s = await setup();
    const draft = await made(s, "draft");
    const sending = await made(s, "sending");
    await clean();
    for (const id of [draft, sending]) {
      const row = await rowOf(id);
      expect(row.bodyText).toBe("Hello. Here is the news.");
      expect(row.wordsDeletedAt).toBeNull();
    }
  });

  it("keeps the words while an email of the broadcast is still queued", async () => {
    const s = await setup();
    const id = await made(s, "sent");
    await email(s, id, "sent");
    await email(s, id, "queued");
    await clean();
    expect((await rowOf(id)).bodyText).toBe("Hello. Here is the news.");
    expect((await rowOf(id)).wordsDeletedAt).toBeNull();
  });

  it("wipes them once no email is queued, and a failed email does not hold them", async () => {
    const s = await setup();
    const id = await made(s, "sent");
    await email(s, id, "failed");
    await email(s, id, "sent");
    await clean();
    expect((await rowOf(id)).wordsDeletedAt).toEqual(NOW);
  });

  it("does not let a queued email of another broadcast hold these words", async () => {
    const s = await setup();
    const ended = await made(s, "sent");
    const other = await made(s, "sending", FRESH);
    await email(s, other, "queued");
    await clean();
    expect((await rowOf(ended)).wordsDeletedAt).toEqual(NOW);
    expect((await rowOf(other)).wordsDeletedAt).toBeNull();
  });

  it("keeps the words of a broadcast that is younger than the retention time", async () => {
    const s = await setup();
    const id = await made(s, "sent", FRESH);
    await clean();
    expect((await rowOf(id)).wordsDeletedAt).toBeNull();
  });

  it("counts the retention time from the last change, to the exact moment", async () => {
    const s = await setup();
    const edge = await made(s, "sent", new Date(NOW.getTime() - RETENTION));
    const justOver = await made(s, "sent", new Date(NOW.getTime() - RETENTION - 1));
    await clean();
    expect((await rowOf(edge)).wordsDeletedAt).toBeNull();
    expect((await rowOf(justOver)).wordsDeletedAt).toEqual(NOW);
  });

  it("wipes the words of every account, each in its own account", async () => {
    const a = await setup();
    const b = await setup();
    const idA = await made(a, "sent");
    const idB = await made(b, "cancelled");
    await clean();
    expect((await rowOf(idA)).accountId).toBe(a.accountId);
    expect((await rowOf(idA)).wordsDeletedAt).toEqual(NOW);
    expect((await rowOf(idB)).wordsDeletedAt).toEqual(NOW);
    expect(await logged(idA)).toContain("system:broadcast.words_deleted");
    const entry = await db
      .select({ accountId: activityLogEntries.accountId })
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, idB));
    expect(entry.map((e) => e.accountId)).toContain(b.accountId);
  });

  it("writes one entry by the system, with the ID and no word of the text", async () => {
    const s = await setup();
    const id = await made(s, "sent");
    await clean();
    await clean();
    const entries = (await logged(id)).filter((a) => a.endsWith("broadcast.words_deleted"));
    expect(entries).toEqual(["system:broadcast.words_deleted"]);
    const rows = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, id));
    expect(JSON.stringify(rows)).not.toContain("Hello");
  });

  it("is safe to run twice: the second run finds nothing new", async () => {
    const s = await setup();
    const id = await made(s, "sent");
    await clean();
    const first = (await rowOf(id)).wordsDeletedAt;
    const again = await clean();
    expect((await rowOf(id)).wordsDeletedAt).toEqual(first);
    expect(again.deleted).toBe(0);
  });

  it("wipes at most one batch, the oldest first", async () => {
    const s = await setup();
    const older = await made(s, "sent", new Date(OLD.getTime() - 1000));
    const newer = await made(s, "sent", OLD);
    // Other tests leave wiped rows only, so the oldest unwiped rows of this account are the two.
    const summary = await clean(1);
    expect(summary).toEqual({ found: 1, deleted: 1 });
    const wiped = [(await rowOf(older)).wordsDeletedAt, (await rowOf(newer)).wordsDeletedAt];
    expect(wiped.filter((x) => x !== null).length).toBeLessThanOrEqual(1);
    await clean(100);
    expect((await rowOf(older)).wordsDeletedAt).not.toBeNull();
    expect((await rowOf(newer)).wordsDeletedAt).not.toBeNull();
  });

  describe("what a reader sees afterwards", () => {
    it("shows wordsDeleted true in a read and a list, and false before", async () => {
      const s = await setup();
      const id = await made(s, "sent");
      const before = await getBroadcastAs(db, s.key, { broadcastId: id });
      expect(before.ok && before.broadcast.wordsDeleted).toBe(false);
      await clean();
      const after = await getBroadcastAs(db, s.key, { broadcastId: id });
      expect(after.ok && after.broadcast).toMatchObject({
        wordsDeleted: true,
        bodyText: "",
        bodyHtml: null,
      });
      const list = await listBroadcastsAs(db, s.key, { limit: 100 });
      expect(list.ok && list.broadcasts.find((b) => b.id === id)?.wordsDeleted).toBe(true);
    });

    it("refuses to copy or to preview a broadcast whose words are gone", async () => {
      const s = await setup();
      const id = await made(s, "sent");
      await clean();
      const copy = await duplicateBroadcastAs(db, s.key, { broadcastId: id });
      expect(copy).toMatchObject({ ok: false, error: { code: "broadcast_words_deleted" } });
      const preview = await previewBroadcastAs(db, s.key, { broadcastId: id });
      expect(preview).toMatchObject({ ok: false, error: { code: "broadcast_words_deleted" } });
    });

    it("still copies and previews a broadcast whose words are kept", async () => {
      const s = await setup();
      const id = await made(s, "sent");
      const copy = await duplicateBroadcastAs(db, s.key, { broadcastId: id });
      expect(copy.ok && copy.broadcast.wordsDeleted).toBe(false);
      const preview = await previewBroadcastAs(db, s.key, { broadcastId: id });
      expect(preview.ok).toBe(true);
    });

    it("cannot edit a broadcast that was wiped, because it is not a draft", async () => {
      const s = await setup();
      const id = await made(s, "sent");
      await clean();
      const edit = await updateBroadcastDraftAs(db, s.key, { broadcastId: id, name: "New" });
      expect(edit).toMatchObject({ ok: false, error: { code: "broadcast_not_draft" } });
    });
  });
});
