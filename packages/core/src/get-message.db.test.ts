import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { createApiKey, type KeyCaller } from "./api-keys.js";
import { getMessageAs } from "./get-message.js";
import { recordEmailEvent } from "./record-email-event.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("getMessageAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let eventCounter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Get ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  const caller = (setup: Setup, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes,
  });

  async function addMessage(
    setup: Setup,
    options: {
      fromName?: string | null;
      status?: "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
      sentAt?: Date | null;
      failureCode?: string | null;
    } = {},
  ) {
    const to = `person${++counter}@example.org`;
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: to })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        fromName: options.fromName === undefined ? "Example Team" : options.fromName,
        subject: "Example subject",
        status: options.status ?? "queued",
        sentAt: options.sentAt ?? null,
        failureCode: options.failureCode ?? null,
        sesMessageId: options.sentAt ? "ses-example-secret-id" : null,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { id: message.id, to, createdAt: message.createdAt };
  }

  const record = (
    setup: Setup,
    messageId: string,
    type: "delivered" | "hard_bounce" | "soft_bounce" | "complaint",
    occurredAt: Date,
  ) =>
    recordEmailEvent(db, {
      accountId: setup.accountId,
      messageId,
      type,
      sourceEventId: `get-event-${++eventCounter}`,
      occurredAt,
    });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives the email with its sender, recipient, subject and no events", async () => {
    const setup = await makeAccount();
    const message = await addMessage(setup);

    const result = await getMessageAs(db, caller(setup), { messageId: message.id });

    expect(result).toEqual({
      ok: true,
      message: {
        id: message.id,
        stream: "transactional",
        status: "queued",
        from: "hello@verified.example.com",
        fromName: "Example Team",
        replyTo: null,
        tags: [],
        to: message.to,
        subject: "Example subject",
        createdAt: message.createdAt,
        sentAt: null,
        failureCode: null,
        broadcastId: null,
        events: [],
      },
    });
  });

  it("gives a null from name when the email had none", async () => {
    const setup = await makeAccount();
    const message = await addMessage(setup, { fromName: null });
    const result = await getMessageAs(db, caller(setup), { messageId: message.id });
    expect(result.ok && result.message.fromName).toBeNull();
  });

  it("gives the sent time, the failure code and the status", async () => {
    const setup = await makeAccount();
    const sentAt = new Date("2026-12-22T10:00:00Z");
    const sent = await addMessage(setup, { status: "sent", sentAt });
    const failed = await addMessage(setup, { status: "failed", failureCode: "body_missing" });

    const one = await getMessageAs(db, caller(setup), { messageId: sent.id });
    const two = await getMessageAs(db, caller(setup), { messageId: failed.id });

    expect(one.ok && one.message).toMatchObject({ status: "sent", sentAt, failureCode: null });
    expect(two.ok && two.message).toMatchObject({
      status: "failed",
      sentAt: null,
      failureCode: "body_missing",
    });
  });

  it("never gives the SES message ID or the body", async () => {
    const setup = await makeAccount();
    const message = await addMessage(setup, { status: "sent", sentAt: new Date() });
    const result = await getMessageAs(db, caller(setup), { messageId: message.id });
    const text = JSON.stringify(result);
    expect(text).not.toContain("ses-example-secret-id");
    expect(result.ok && Object.keys(result.message).sort()).toEqual(
      [
        "broadcastId",
        "createdAt",
        "events",
        "failureCode",
        "from",
        "fromName",
        "id",
        "replyTo",
        "sentAt",
        "status",
        "stream",
        "subject",
        "tags",
        "to",
      ].sort(),
    );
  });

  it("lists the events oldest first, with their type and time only", async () => {
    const setup = await makeAccount();
    const message = await addMessage(setup, { status: "sent", sentAt: new Date() });
    const late = new Date("2026-12-22T12:00:00Z");
    const early = new Date("2026-12-22T09:00:00Z");
    // Saved in the wrong order on purpose.
    await record(setup, message.id, "soft_bounce", late);
    await record(setup, message.id, "delivered", early);

    const result = await getMessageAs(db, caller(setup), { messageId: message.id });

    expect(result.ok && result.message.events).toEqual([
      { type: "delivered", occurredAt: early },
      { type: "soft_bounce", occurredAt: late },
    ]);
  });

  it("holds at most 100 events", async () => {
    const setup = await makeAccount();
    const message = await addMessage(setup, { status: "sent", sentAt: new Date() });
    const base = new Date("2026-12-22T00:00:00Z").getTime();
    await db.insert(emailEvents).values(
      Array.from({ length: 105 }, (_, index) => ({
        accountId: setup.accountId,
        messageId: message.id,
        type: "soft_bounce" as const,
        sourceEventId: `get-many-${index}`,
        occurredAt: new Date(base + index * 1000),
      })),
    );
    const result = await getMessageAs(db, caller(setup), { messageId: message.id });
    const events = result.ok ? result.message.events : [];
    expect(events).toHaveLength(100);
    // The oldest 100 are kept, in order.
    expect(events[0]?.occurredAt).toEqual(new Date(base));
    expect(events[99]?.occurredAt).toEqual(new Date(base + 99 * 1000));
  });

  it("does not mix up the events of two emails", async () => {
    const setup = await makeAccount();
    const mine = await addMessage(setup, { status: "sent", sentAt: new Date() });
    const other = await addMessage(setup, { status: "sent", sentAt: new Date() });
    await record(setup, other.id, "complaint", new Date("2026-12-22T09:00:00Z"));
    const result = await getMessageAs(db, caller(setup), { messageId: mine.id });
    expect(result.ok && result.message.events).toEqual([]);
  });

  it("answers message_not_found for an email that does not exist", async () => {
    const setup = await makeAccount();
    const result = await getMessageAs(db, caller(setup), {
      messageId: "msg_doesnotexist000000000000",
    });
    expect(result).toEqual({
      ok: false,
      error: {
        code: "message_not_found",
        message: "No email with this ID. Check the ID and try again.",
        field: "id",
      },
    });
  });

  it("gives another account's email the same answer as one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const secret = await addMessage(theirs);
    await record(theirs, secret.id, "complaint", new Date("2026-12-22T09:00:00Z"));

    const result = await getMessageAs(db, caller(mine), { messageId: secret.id });
    const missing = await getMessageAs(db, caller(mine), {
      messageId: "msg_doesnotexist000000000000",
    });

    expect(result).toEqual(missing);
    expect(JSON.stringify(result)).not.toContain(secret.to);
  });

  describe("the emails:read scope", () => {
    it("refuses a key that has only emails:send", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup);
      const result = await getMessageAs(db, caller(setup, ["emails:send"]), {
        messageId: message.id,
      });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot read emails. Use a key with the emails:read scope.",
        },
      });
    });

    it("refuses a key with no scopes, before it looks at any email", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup);
      const result = await getMessageAs(db, caller(setup, []), { messageId: message.id });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("answers missing_scope and not message_not_found, so a key without the scope learns nothing", async () => {
      const setup = await makeAccount();
      const result = await getMessageAs(db, caller(setup, ["emails:send"]), {
        messageId: "msg_doesnotexist000000000000",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("accepts a key that has both scopes", async () => {
      const setup = await makeAccount();
      const message = await addMessage(setup);
      const result = await getMessageAs(db, caller(setup, ["emails:send", "emails:read"]), {
        messageId: message.id,
      });
      expect(result.ok).toBe(true);
    });

    it("can be given to a new key", async () => {
      const setup = await makeAccount();
      const created = await createApiKey(db, {
        accountId: setup.accountId,
        actor: { type: "system" },
        name: "Example reader",
        scopes: ["emails:read"],
      });
      expect(created.ok && created.key.scopes).toEqual(["emails:read"]);
    });
  });

  it("writes nothing to the activity log when it reads", async () => {
    const setup = await makeAccount();
    const message = await addMessage(setup);
    await getMessageAs(db, caller(setup), { messageId: message.id });
    expect(
      await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, setup.accountId)),
    ).toEqual([]);
  });
});
