import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  eq,
  freeMailboxDomains,
  messages,
  senderIdentities,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SendTransactionalInput, sendTransactional } from "./send-transactional.js";
import { makeMemoryBodyStore, withEmptyFreeMailboxList } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const actor = { type: "key" as const, id: "key_example" };

describe("sendTransactional", () => {
  const { db, close } = createDb(connectionString);
  const memory = makeMemoryBodyStore();
  const deps = { bodies: memory };
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  // A new recipient for each test, so tests do not touch each other's rows.
  const recipient = () => `person${++counter}@example.org`;
  const input = (overrides: Partial<SendTransactionalInput> = {}): SendTransactionalInput => ({
    accountId: a,
    actor,
    from: "hello@verified.example.com",
    to: recipient(),
    subject: "Example subject",
    text: "Example body.",
    ...overrides,
  });

  const countMessages = async (accountId: string) =>
    (await db.select({ id: messages.id }).from(messages).where(eq(messages.accountId, accountId)))
      .length;
  const findContacts = (accountId: string, email: string) =>
    db
      .select()
      .from(contacts)
      .where(and(eq(contacts.accountId, accountId), eq(contacts.email, email)));

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Sender A" }, { name: "Example Sender B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    // The tests for a free mailbox sender need this site on the list. See D-027 and D-028.
    await db
      .insert(freeMailboxDomains)
      .values({ domain: "freemail.example.net" })
      .onConflictDoNothing();
    await db.insert(domains).values([
      { accountId: a, name: "verified.example.com", status: "verified" },
      { accountId: a, name: "pending.example.com", status: "pending" },
      { accountId: a, name: "freemail.example.net", status: "verified" },
      { accountId: b, name: "other.example.com", status: "verified" },
    ]);
  });

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await db
      .delete(freeMailboxDomains)
      .where(eq(freeMailboxDomains.domain, "freemail.example.net"));
    await close();
  });

  it("queues a transactional message and creates a never-subscribed contact", async () => {
    const to = recipient();
    const result = await sendTransactional(db, input({ to }), deps);
    expect(result).toMatchObject({ ok: true, duplicate: false });
    if (!result.ok) return;

    const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
    expect(message).toMatchObject({
      accountId: a,
      contactId: result.contactId,
      stream: "transactional",
      status: "queued",
      fromAddress: "hello@verified.example.com",
      subject: "Example subject",
    });
    const [contact] = await findContacts(a, to);
    expect(contact?.id).toBe(result.contactId);
    expect(contact?.subscriptionStatus).toBe("never_subscribed");
  });

  describe("reply-to and tags (D-134)", () => {
    const rowOf = async (id: string) => {
      const [row] = await db.select().from(messages).where(eq(messages.id, id));
      if (!row) throw new Error("The message is gone.");
      return row;
    };

    it("saves nothing extra when they are not given", async () => {
      const result = await sendTransactional(db, input(), deps);
      if (!result.ok) throw new Error("Send should work.");
      expect(await rowOf(result.messageId)).toMatchObject({ replyTo: null, tags: [] });
    });

    it("saves the reply-to in lower case and the tags in order, without repeats", async () => {
      const result = await sendTransactional(
        db,
        input({ replyTo: " Help@Example.COM ", tags: ["receipt", "order", "receipt"] }),
        deps,
      );
      if (!result.ok) throw new Error("Send should work.");
      expect(await rowOf(result.messageId)).toMatchObject({
        replyTo: "help@example.com",
        tags: ["receipt", "order"],
      });
    });

    it("refuses a bad reply-to or bad tags and saves nothing", async () => {
      const before = await countMessages(a);
      const putsBefore = memory.puts.length;
      expect(await sendTransactional(db, input({ replyTo: "nope" }), deps)).toMatchObject({
        ok: false,
        error: { code: "invalid_reply_to", field: "replyTo" },
      });
      expect(await sendTransactional(db, input({ tags: ["has space"] }), deps)).toMatchObject({
        ok: false,
        error: { code: "invalid_tags", field: "tags" },
      });
      expect(await countMessages(a)).toBe(before);
      expect(memory.puts).toHaveLength(putsBefore);
    });

    it("keeps the first email on a repeat of the same idempotency key", async () => {
      const to = recipient();
      const key = `reply-key-${Date.now()}`;
      const first = await sendTransactional(
        db,
        input({ to, idempotencyKey: key, replyTo: "first@example.com", tags: ["one"] }),
        deps,
      );
      const second = await sendTransactional(
        db,
        input({ to, idempotencyKey: key, replyTo: "second@example.com", tags: ["two"] }),
        deps,
      );
      if (!first.ok || !second.ok) throw new Error("Both sends should work.");
      expect(second.messageId).toBe(first.messageId);
      expect(await rowOf(first.messageId)).toMatchObject({
        replyTo: "first@example.com",
        tags: ["one"],
      });
    });

    it("does not stop a send for a suppressed or free-mailbox reply-to", async () => {
      const blocked = `blocked${Date.now()}@example.org`;
      await db
        .insert(suppressions)
        .values({ accountId: a, email: blocked, reason: "bounce", scope: "all" });
      const result = await sendTransactional(db, input({ replyTo: blocked }), deps);
      expect(result).toMatchObject({ ok: true });
      const free = await sendTransactional(
        db,
        input({ replyTo: "someone@freemail.example.net" }),
        deps,
      );
      expect(free).toMatchObject({ ok: true });
    });
  });

  it("writes one activity entry that names the message and holds no address", async () => {
    const result = await sendTransactional(db, input(), deps);
    if (!result.ok) throw new Error("Send should work.");
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, result.messageId));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      accountId: a,
      actorType: "key",
      actorId: "key_example",
      action: "message.queued",
      targetType: "message",
    });
    expect(JSON.stringify(entries)).not.toContain("@");
  });

  it("saves addresses in lower case", async () => {
    const result = await sendTransactional(
      db,
      input({ from: "Hello@Verified.Example.COM", to: "Mixed.Case@Example.ORG" }),
      deps,
    );
    expect(result.ok).toBe(true);
    expect(await findContacts(a, "mixed.case@example.org")).toHaveLength(1);
  });

  it("reuses one contact for the same recipient", async () => {
    const to = recipient();
    const first = await sendTransactional(db, input({ to }), deps);
    const second = await sendTransactional(db, input({ to }), deps);
    if (!first.ok || !second.ok) throw new Error("Both sends should work.");
    expect(second.contactId).toBe(first.contactId);
    expect(second.messageId).not.toBe(first.messageId);
    expect(await findContacts(a, to)).toHaveLength(1);
  });

  describe("refusals", () => {
    it.each([
      ["from", { from: "not an address" }],
      ["to", { to: "not an address" }],
    ])("refuses a bad %s address and names the field", async (field, overrides) => {
      const before = await countMessages(a);
      const result = await sendTransactional(db, input(overrides), deps);
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_email", field } });
      expect(await countMessages(a)).toBe(before);
    });

    it("refuses an empty subject", async () => {
      const result = await sendTransactional(db, input({ subject: "   " }), deps);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_subject", field: "subject" },
      });
    });

    it("refuses a free-mailbox sender, even if a domain row exists for it", async () => {
      const to = recipient();
      const result = await sendTransactional(
        db,
        input({ from: "someone@freemail.example.net", to }),
        deps,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_allowed" } });
      expect(await findContacts(a, to)).toHaveLength(0);
    });

    it("refuses a domain that is not verified", async () => {
      const result = await sendTransactional(
        db,
        input({ from: "hello@pending.example.com" }),
        deps,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_verified" } });
    });

    it("refuses a domain that is not in the account", async () => {
      const result = await sendTransactional(
        db,
        input({ from: "hello@unknown.example.com" }),
        deps,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_found" } });
    });

    it("treats another account's domain as not found", async () => {
      const result = await sendTransactional(db, input({ from: "hello@other.example.com" }), deps);
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_found" } });
      // The other account can still use its own domain.
      const own = await sendTransactional(
        db,
        input({ accountId: b, from: "hello@other.example.com" }),
        deps,
      );
      expect(own.ok).toBe(true);
    });

    it("refuses a suppressed recipient and creates no contact or message", async () => {
      const to = recipient();
      await db.insert(suppressions).values({ accountId: a, email: to, reason: "bounce" });
      const before = await countMessages(a);
      const result = await sendTransactional(db, input({ to: to.toUpperCase() }), deps);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "recipient_suppressed", field: "to" },
      });
      expect(await findContacts(a, to)).toHaveLength(0);
      expect(await countMessages(a)).toBe(before);
    });

    it("is not blocked by a suppression in another account", async () => {
      const to = recipient();
      await db.insert(suppressions).values({ accountId: b, email: to, reason: "complaint" });
      expect((await sendTransactional(db, input({ to }), deps)).ok).toBe(true);
    });

    it("never puts an address in an error message", async () => {
      const to = recipient();
      await db.insert(suppressions).values({ accountId: a, email: to, reason: "manual" });
      const result = await sendTransactional(db, input({ to }), deps);
      expect(JSON.stringify(result)).not.toContain(to);
    });
  });

  it("still sends to a contact who unsubscribed from marketing, if the address is not suppressed", async () => {
    const to = recipient();
    await db
      .insert(contacts)
      .values({ accountId: a, email: to, subscriptionStatus: "unsubscribed" });
    const result = await sendTransactional(db, input({ to }), deps);
    expect(result.ok).toBe(true);
    const [contact] = await findContacts(a, to);
    expect(contact?.subscriptionStatus).toBe("unsubscribed");
  });

  describe("idempotency", () => {
    it("returns the same message for the same key and logs once", async () => {
      const to = recipient();
      const first = await sendTransactional(db, input({ to, idempotencyKey: "same-key" }), deps);
      const second = await sendTransactional(db, input({ to, idempotencyKey: "same-key" }), deps);
      if (!first.ok || !second.ok) throw new Error("Both sends should work.");
      expect(first.duplicate).toBe(false);
      expect(second).toMatchObject({ duplicate: true, messageId: first.messageId });
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, first.messageId));
      expect(entries).toHaveLength(1);
    });

    it("makes one message when the same key arrives five times at once", async () => {
      const to = recipient();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          sendTransactional(db, input({ to, idempotencyKey: "race-key" }), deps),
        ),
      );
      const ids = new Set(results.map((r) => (r.ok ? r.messageId : "failed")));
      expect(ids.size).toBe(1);
      expect(ids.has("failed")).toBe(false);
      expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
      const rows = await db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.accountId, a), eq(messages.idempotencyKey, "race-key")));
      expect(rows).toHaveLength(1);
    });

    it("lets two accounts use the same key", async () => {
      const first = await sendTransactional(db, input({ idempotencyKey: "shared-key" }), deps);
      const second = await sendTransactional(
        db,
        input({ accountId: b, from: "hello@other.example.com", idempotencyKey: "shared-key" }),
        deps,
      );
      if (!first.ok || !second.ok) throw new Error("Both sends should work.");
      expect(second.duplicate).toBe(false);
      expect(second.messageId).not.toBe(first.messageId);
    });
  });

  describe("with a sender identity (D-021)", () => {
    let c = "";
    let verifiedSender = "";
    let pendingSender = "";
    let freeSender = "";
    let theirSender = "";
    let pausedSender = "";

    const identity = async (accountId: string, domainName: string, local: string, name: string) => {
      const [domain] = await db
        .select({ id: domains.id })
        .from(domains)
        .where(and(eq(domains.accountId, accountId), eq(domains.name, domainName)));
      if (!domain) throw new Error("Setup failed: no domain.");
      const [row] = await db
        .insert(senderIdentities)
        .values({
          accountId,
          domainId: domain.id,
          fromEmail: `${local}@${domainName}`,
          fromName: name,
        })
        .returning({ id: senderIdentities.id });
      if (!row) throw new Error("Setup failed: no identity.");
      return row.id;
    };
    const withSender = (
      senderId: string,
      overrides: Partial<SendTransactionalInput> = {},
    ): SendTransactionalInput => input({ from: undefined, senderId, ...overrides });

    beforeAll(async () => {
      verifiedSender = await identity(a, "verified.example.com", "team", "Example Team");
      pendingSender = await identity(a, "pending.example.com", "team", "Pending Team");
      freeSender = await identity(a, "freemail.example.net", "team", "Free Team");
      theirSender = await identity(b, "other.example.com", "team", "Their Team");
      // A separate account, so pausing its stream does not touch the other tests.
      const [account] = await db.insert(accounts).values({ name: "Example Sender C" }).returning();
      if (!account) throw new Error("Setup failed: no account.");
      c = account.id;
      accountIds.push(c);
      await db
        .insert(domains)
        .values({ accountId: c, name: "paused.example.com", status: "verified" });
      pausedSender = await identity(c, "paused.example.com", "team", "Paused Team");
    });

    it("sends with the identity's address and saves its name on the message", async () => {
      const result = await sendTransactional(db, withSender(verifiedSender), deps);
      if (!result.ok) throw new Error("This should work.");
      const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
      expect(message).toMatchObject({
        stream: "transactional",
        status: "queued",
        fromAddress: "team@verified.example.com",
        fromName: "Example Team",
      });
    });

    it("keeps the name on the message when the identity changes later", async () => {
      const result = await sendTransactional(db, withSender(verifiedSender), deps);
      if (!result.ok) throw new Error("This should work.");
      await db
        .update(senderIdentities)
        .set({ fromName: "Renamed Team" })
        .where(eq(senderIdentities.id, verifiedSender));
      const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
      expect(message?.fromName).toBe("Example Team");
      await db
        .update(senderIdentities)
        .set({ fromName: "Example Team" })
        .where(eq(senderIdentities.id, verifiedSender));
    });

    it("leaves the name empty when a plain address is used", async () => {
      const result = await sendTransactional(db, input(), deps);
      if (!result.ok) throw new Error("This should work.");
      const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
      expect(message?.fromName).toBeNull();
    });

    it("needs exactly one of a from address and a sender, and saves nothing", async () => {
      const before = await countMessages(a);
      const both = await sendTransactional(db, input({ senderId: verifiedSender }), deps);
      const neither = await sendTransactional(db, input({ from: undefined }), deps);
      for (const result of [both, neither]) {
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_sender", field: "senderId" },
        });
      }
      expect(await countMessages(a)).toBe(before);
    });

    it("refuses a sender that does not exist, or belongs to another account", async () => {
      const before = await countMessages(a);
      for (const senderId of ["snd_000000000000000000000000", theirSender]) {
        const result = await sendTransactional(db, withSender(senderId), deps);
        expect(result).toMatchObject({
          ok: false,
          error: { code: "sender_not_found", field: "senderId" },
        });
      }
      expect(await countMessages(a)).toBe(before);
    });

    it("refuses a sender whose domain is not verified", async () => {
      const result = await sendTransactional(db, withSender(pendingSender), deps);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_verified", field: "senderId" },
      });
    });

    it("refuses a sender on a domain that is now a free mailbox", async () => {
      const result = await sendTransactional(db, withSender(freeSender), deps);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "sender_domain_not_allowed", field: "senderId" },
      });
    });

    it("still refuses a recipient blocked from all mail", async () => {
      const to = recipient();
      await db.insert(suppressions).values({ accountId: a, email: to, reason: "bounce" });
      const result = await sendTransactional(db, withSender(verifiedSender, { to }), deps);
      expect(result).toMatchObject({ ok: false, error: { code: "recipient_suppressed" } });
    });

    it("still sends to a recipient who only unsubscribed from marketing", async () => {
      const to = recipient();
      await db
        .insert(suppressions)
        .values({ accountId: a, email: to, reason: "unsubscribe", scope: "marketing" });
      const result = await sendTransactional(db, withSender(verifiedSender, { to }), deps);
      expect(result.ok).toBe(true);
    });

    it("still refuses when the transactional stream is paused", async () => {
      await db
        .insert(streamPauses)
        .values({ accountId: c, stream: "transactional", reason: "bounce_rate" });
      const result = await sendTransactional(db, withSender(pausedSender, { accountId: c }), deps);
      expect(result).toMatchObject({ ok: false, error: { code: "stream_paused" } });
    });

    it("returns the first answer for the same idempotency key", async () => {
      const to = recipient();
      const idempotencyKey = "sender-identity-key";
      const first = await sendTransactional(
        db,
        withSender(verifiedSender, { to, idempotencyKey }),
        deps,
      );
      const second = await sendTransactional(
        db,
        withSender(verifiedSender, { to, idempotencyKey }),
        deps,
      );
      if (!first.ok || !second.ok) throw new Error("Both sends should work.");
      expect(second).toMatchObject({ duplicate: true, messageId: first.messageId });
    });

    it("does not put the address or the name in the activity log", async () => {
      const result = await sendTransactional(db, withSender(verifiedSender), deps);
      if (!result.ok) throw new Error("This should work.");
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, result.messageId));
      expect(entries).toHaveLength(1);
      const text = JSON.stringify(entries);
      expect(text).not.toContain("team@");
      expect(text).not.toContain("Example Team");
    });

    describe("the free-mailbox list comes from the table (D-028)", () => {
      const LATER_FREE = "later-free.example.net";
      let laterSender = "";
      const addToList = () => db.insert(freeMailboxDomains).values({ domain: LATER_FREE });
      const removeFromList = () =>
        db.delete(freeMailboxDomains).where(eq(freeMailboxDomains.domain, LATER_FREE));

      beforeAll(async () => {
        await db.insert(domains).values({ accountId: a, name: LATER_FREE, status: "verified" });
        laterSender = await identity(a, LATER_FREE, "team", "Later Team");
      });
      afterAll(async () => {
        await removeFromList();
      });

      it("refuses a plain from address once its domain joins the list, and allows it after it leaves", async () => {
        const from = `hello@${LATER_FREE}`;
        expect((await sendTransactional(db, input({ from }), deps)).ok).toBe(true);
        await addToList();
        try {
          const refused = await sendTransactional(db, input({ from }), deps);
          expect(refused).toMatchObject({
            ok: false,
            error: { code: "sender_domain_not_allowed", field: "from" },
          });
        } finally {
          await removeFromList();
        }
        expect((await sendTransactional(db, input({ from }), deps)).ok).toBe(true);
      });

      it("refuses a sender identity once its domain joins the list, and allows it after it leaves", async () => {
        expect((await sendTransactional(db, withSender(laterSender), deps)).ok).toBe(true);
        await addToList();
        try {
          const refused = await sendTransactional(db, withSender(laterSender), deps);
          expect(refused).toMatchObject({
            ok: false,
            error: { code: "sender_domain_not_allowed", field: "senderId" },
          });
        } finally {
          await removeFromList();
        }
        expect((await sendTransactional(db, withSender(laterSender), deps)).ok).toBe(true);
      });

      it.each([
        ["a plain from address", () => input()],
        ["a sender identity", () => withSender(verifiedSender)],
      ])(
        "throws when the list is empty, so a missing list cannot let a free mailbox send (%s)",
        async (_name, make) => {
          const outcome = await withEmptyFreeMailboxList(db, (empty) =>
            sendTransactional(empty, make(), deps).then(
              () => "did not throw",
              (error: unknown) => error,
            ),
          );
          expect(outcome).toBeInstanceOf(Error);
          expect((outcome as Error).message).toMatch(/free-mailbox list is empty/);
        },
      );
    });
  });
  describe("the body (D-031)", () => {
    const keyOf = (messageId: string, accountId = a) => `${accountId}/${messageId}`;
    const countActivity = async (accountId: string) =>
      (
        await db
          .select({ id: activityLogEntries.id })
          .from(activityLogEntries)
          .where(eq(activityLogEntries.accountId, accountId))
      ).length;

    it("saves the body under accountId/messageId", async () => {
      const result = await sendTransactional(
        db,
        input({ text: "Hello there.", html: "<p>Hello there.</p>" }),
        deps,
      );
      if (!result.ok) throw new Error("Send should work.");
      expect(memory.saved.get(keyOf(result.messageId))).toEqual({
        text: "Hello there.",
        html: "<p>Hello there.</p>",
      });
    });

    it.each([
      ["text only", { text: "Only text.", html: undefined }],
      ["html only", { text: undefined, html: "<p>Only html.</p>" }],
    ])("accepts a body with %s", async (_name, body) => {
      const result = await sendTransactional(db, input(body), deps);
      if (!result.ok) throw new Error("Send should work.");
      expect(memory.saved.get(keyOf(result.messageId))).toEqual(body);
    });

    it("keeps the body out of Postgres and out of the activity log", async () => {
      const words = "private words for this test only";
      const result = await sendTransactional(db, input({ text: words }), deps);
      if (!result.ok) throw new Error("Send should work.");
      const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, result.messageId));
      expect(JSON.stringify(message)).not.toContain(words);
      expect(JSON.stringify(entries)).not.toContain(words);
    });

    it.each([
      ["no text and no html", { text: undefined, html: undefined }],
      ["an empty text", { text: "", html: undefined }],
      ["an empty text and an empty html", { text: "", html: "" }],
    ])("refuses %s, and saves nothing", async (_name, body) => {
      const before = { messages: await countMessages(a), puts: memory.puts.length };
      const activityBefore = await countActivity(a);
      const to = recipient();
      const result = await sendTransactional(db, input({ ...body, to }), deps);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_body", field: "text" },
      });
      expect(await countMessages(a)).toBe(before.messages);
      expect(memory.puts).toHaveLength(before.puts);
      expect(await countActivity(a)).toBe(activityBefore);
      expect(await findContacts(a, to)).toHaveLength(0);
    });

    it("says what is wrong and what to do, and holds none of the email", async () => {
      const to = recipient();
      const result = await sendTransactional(db, input({ text: "", to }), deps);
      if (result.ok) throw new Error("Send should fail.");
      expect(result.error.message).toBe(
        "The email has no body. Add a text body or an HTML body and try again.",
      );
      expect(JSON.stringify(result)).not.toContain(to);
    });

    describe("when the body store fails", () => {
      const failing = {
        bodies: {
          put: async () => {
            throw new Error("The bucket is down.");
          },
        },
      };

      it("saves no message, no contact and no log entry, and tells the caller", async () => {
        const to = recipient();
        const messagesBefore = await countMessages(a);
        const activityBefore = await countActivity(a);
        await expect(sendTransactional(db, input({ to }), failing)).rejects.toThrow(
          "The bucket is down.",
        );
        expect(await countMessages(a)).toBe(messagesBefore);
        expect(await countActivity(a)).toBe(activityBefore);
        expect(await findContacts(a, to)).toHaveLength(0);
      });

      it("lets the same key work later, once the store is back", async () => {
        const to = recipient();
        const key = "key-after-store-failure";
        await expect(
          sendTransactional(db, input({ to, idempotencyKey: key }), failing),
        ).rejects.toThrow("The bucket is down.");
        const result = await sendTransactional(db, input({ to, idempotencyKey: key }), deps);
        expect(result).toMatchObject({ ok: true, duplicate: false });
        if (!result.ok) return;
        expect(memory.saved.has(keyOf(result.messageId))).toBe(true);
      });
    });

    describe("a repeat of the same key", () => {
      it("returns the first message, writes no second body, and keeps the first body", async () => {
        const to = recipient();
        const key = "key-body-repeat";
        const first = await sendTransactional(
          db,
          input({ to, idempotencyKey: key, text: "First body." }),
          deps,
        );
        if (!first.ok) throw new Error("Send should work.");
        const putsAfterFirst = memory.puts.length;

        const second = await sendTransactional(
          db,
          input({ to, idempotencyKey: key, text: "A different body." }),
          deps,
        );
        expect(second).toMatchObject({ ok: true, duplicate: true, messageId: first.messageId });
        expect(memory.puts).toHaveLength(putsAfterFirst);
        expect(memory.saved.get(keyOf(first.messageId))).toEqual({
          text: "First body.",
          html: undefined,
        });
      });

      it("writes exactly one body when five sends with the same key run at once", async () => {
        const to = recipient();
        const key = "key-body-race";
        const putsBefore = memory.puts.length;
        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            sendTransactional(db, input({ to, idempotencyKey: key }), deps),
          ),
        );
        const ids = new Set(results.map((r) => (r.ok ? r.messageId : "failed")));
        expect(ids.size).toBe(1);
        expect(ids.has("failed")).toBe(false);
        expect(memory.puts.length - putsBefore).toBe(1);
      });
    });

    describe("a refused send writes no body", () => {
      it.each([
        ["a bad to address", () => input({ to: "not-an-address" })],
        ["an empty subject", () => input({ subject: "  " })],
        ["an unverified domain", () => input({ from: "hello@pending.example.com" })],
        ["a domain that is not set up", () => input({ from: "hello@unknown.example.com" })],
        ["a free-mailbox sender", () => input({ from: "someone@freemail.example.net" })],
        ["a sender and a from address together", () => input({ senderId: "snd_example" })],
      ])("%s", async (_name, make) => {
        const putsBefore = memory.puts.length;
        const result = await sendTransactional(db, make(), deps);
        expect(result.ok).toBe(false);
        expect(memory.puts).toHaveLength(putsBefore);
      });

      it("a suppressed recipient", async () => {
        const to = recipient();
        await db
          .insert(suppressions)
          .values({ accountId: a, email: to, reason: "bounce", scope: "all" });
        const putsBefore = memory.puts.length;
        const result = await sendTransactional(db, input({ to }), deps);
        expect(result).toMatchObject({ ok: false, error: { code: "recipient_suppressed" } });
        expect(memory.puts).toHaveLength(putsBefore);
      });
    });
  });
});
