import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SendTransactionalInput, sendTransactional } from "./send-transactional.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const config = { freeMailboxDomains: ["freemail.example.net"] };
const actor = { type: "key" as const, id: "key_example" };

describe("sendTransactional", () => {
  const { db, close } = createDb(connectionString);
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
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("queues a transactional message and creates a never-subscribed contact", async () => {
    const to = recipient();
    const result = await sendTransactional(db, config, input({ to }));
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

  it("writes one activity entry that names the message and holds no address", async () => {
    const result = await sendTransactional(db, config, input());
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
      config,
      input({ from: "Hello@Verified.Example.COM", to: "Mixed.Case@Example.ORG" }),
    );
    expect(result.ok).toBe(true);
    expect(await findContacts(a, "mixed.case@example.org")).toHaveLength(1);
  });

  it("reuses one contact for the same recipient", async () => {
    const to = recipient();
    const first = await sendTransactional(db, config, input({ to }));
    const second = await sendTransactional(db, config, input({ to }));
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
      const result = await sendTransactional(db, config, input(overrides));
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_email", field } });
      expect(await countMessages(a)).toBe(before);
    });

    it("refuses an empty subject", async () => {
      const result = await sendTransactional(db, config, input({ subject: "   " }));
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_subject", field: "subject" },
      });
    });

    it("refuses a free-mailbox sender, even if a domain row exists for it", async () => {
      const to = recipient();
      const result = await sendTransactional(
        db,
        config,
        input({ from: "someone@freemail.example.net", to }),
      );
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_allowed" } });
      expect(await findContacts(a, to)).toHaveLength(0);
    });

    it("refuses a domain that is not verified", async () => {
      const result = await sendTransactional(
        db,
        config,
        input({ from: "hello@pending.example.com" }),
      );
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_verified" } });
    });

    it("refuses a domain that is not in the account", async () => {
      const result = await sendTransactional(
        db,
        config,
        input({ from: "hello@unknown.example.com" }),
      );
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_found" } });
    });

    it("treats another account's domain as not found", async () => {
      const result = await sendTransactional(
        db,
        config,
        input({ from: "hello@other.example.com" }),
      );
      expect(result).toMatchObject({ ok: false, error: { code: "sender_domain_not_found" } });
      // The other account can still use its own domain.
      const own = await sendTransactional(
        db,
        config,
        input({ accountId: b, from: "hello@other.example.com" }),
      );
      expect(own.ok).toBe(true);
    });

    it("refuses a suppressed recipient and creates no contact or message", async () => {
      const to = recipient();
      await db.insert(suppressions).values({ accountId: a, email: to, reason: "bounce" });
      const before = await countMessages(a);
      const result = await sendTransactional(db, config, input({ to: to.toUpperCase() }));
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
      expect((await sendTransactional(db, config, input({ to }))).ok).toBe(true);
    });

    it("never puts an address in an error message", async () => {
      const to = recipient();
      await db.insert(suppressions).values({ accountId: a, email: to, reason: "manual" });
      const result = await sendTransactional(db, config, input({ to }));
      expect(JSON.stringify(result)).not.toContain(to);
    });
  });

  it("still sends to a contact who unsubscribed from marketing, if the address is not suppressed", async () => {
    const to = recipient();
    await db
      .insert(contacts)
      .values({ accountId: a, email: to, subscriptionStatus: "unsubscribed" });
    const result = await sendTransactional(db, config, input({ to }));
    expect(result.ok).toBe(true);
    const [contact] = await findContacts(a, to);
    expect(contact?.subscriptionStatus).toBe("unsubscribed");
  });

  describe("idempotency", () => {
    it("returns the same message for the same key and logs once", async () => {
      const to = recipient();
      const first = await sendTransactional(db, config, input({ to, idempotencyKey: "same-key" }));
      const second = await sendTransactional(db, config, input({ to, idempotencyKey: "same-key" }));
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
          sendTransactional(db, config, input({ to, idempotencyKey: "race-key" })),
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
      const first = await sendTransactional(db, config, input({ idempotencyKey: "shared-key" }));
      const second = await sendTransactional(
        db,
        config,
        input({ accountId: b, from: "hello@other.example.com", idempotencyKey: "shared-key" }),
      );
      if (!first.ok || !second.ok) throw new Error("Both sends should work.");
      expect(second.duplicate).toBe(false);
      expect(second.messageId).not.toBe(first.messageId);
    });
  });
});
