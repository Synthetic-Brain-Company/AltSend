import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getEventAs } from "./search-events.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read emails. Use a key with the emails:read scope.";
const NOT_FOUND = {
  code: "event_not_found",
  message: "No event with this ID. Check the ID and try again.",
  field: "id",
};

describe("getEventAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Event Read ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `event-read${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: account.id,
        domainId: domain.id,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { accountId: account.id, messageId: message.id, address: contact.email };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  async function addEvent(
    setup: Setup,
    type: "delivered" | "hard_bounce" | "complaint" = "hard_bounce",
  ) {
    const [event] = await db
      .insert(emailEvents)
      .values({
        accountId: setup.accountId,
        messageId: setup.messageId,
        type,
        sourceEventId: `read-source-${++counter}`,
        occurredAt: new Date("2026-12-01T10:20:30.000Z"),
      })
      .returning();
    if (!event) throw new Error("Setup failed.");
    return event;
  }

  const caller = (setup: Setup, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes,
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives the event with its email, type and time, and nothing else", async () => {
    const setup = await makeAccount();
    const event = await addEvent(setup, "hard_bounce");
    const result = await getEventAs(db, caller(setup), { eventId: event.id });
    expect(result).toEqual({
      ok: true,
      event: {
        id: event.id,
        messageId: setup.messageId,
        type: "hard_bounce",
        occurredAt: new Date("2026-12-01T10:20:30.000Z"),
        likelyMachine: false,
      },
    });
  });

  it("gives no address, no SES ID and no source key", async () => {
    const setup = await makeAccount();
    const event = await addEvent(setup);
    const text = JSON.stringify(await getEventAs(db, caller(setup), { eventId: event.id }));
    expect(text).not.toContain(setup.address);
    expect(text).not.toContain("ses-example-secret-id");
    expect(text).not.toContain("read-source");
    expect(text).not.toContain(setup.accountId);
  });

  it("gives the event that was asked for, not another one of the account", async () => {
    const setup = await makeAccount();
    const one = await addEvent(setup, "delivered");
    const two = await addEvent(setup, "complaint");
    const result = await getEventAs(db, caller(setup), { eventId: two.id });
    expect(result.ok && result.event.id).toBe(two.id);
    expect(result.ok && result.event.type).toBe("complaint");
    expect(result.ok && result.event.id).not.toBe(one.id);
  });

  it("answers event_not_found for an event of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirEvent = await addEvent(theirs, "complaint");
    const foreign = await getEventAs(db, caller(mine), { eventId: theirEvent.id });
    const missing = await getEventAs(db, caller(mine), { eventId: `evt_${"A".repeat(24)}` });
    expect(foreign).toEqual({ ok: false, error: NOT_FOUND });
    expect(missing).toEqual(foreign);
    expect(JSON.stringify(foreign)).not.toContain(theirs.messageId);
  });

  it("answers event_not_found for an ID of the wrong shape, without an error from the database", async () => {
    const setup = await makeAccount();
    expect(await getEventAs(db, caller(setup), { eventId: "nonsense" })).toEqual({
      ok: false,
      error: NOT_FOUND,
    });
  });

  it("refuses a key without the emails:read scope, and reads nothing", async () => {
    const setup = await makeAccount();
    const event = await addEvent(setup);
    for (const scopes of [
      ["emails:send"],
      ["activity:read"],
      ["keys:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await getEventAs(db, caller(setup, scopes), { eventId: event.id })).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before it looks for the event", async () => {
    const setup = await makeAccount();
    const result = await getEventAs(db, caller(setup, []), { eventId: "nonsense" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it("writes nothing to the activity log", async () => {
    const setup = await makeAccount();
    const event = await addEvent(setup);
    const count = async () =>
      (
        await db
          .select()
          .from(activityLogEntries)
          .where(eq(activityLogEntries.accountId, setup.accountId))
      ).length;
    const before = await count();
    await getEventAs(db, caller(setup), { eventId: event.id });
    expect(await count()).toBe(before);
  });
});
