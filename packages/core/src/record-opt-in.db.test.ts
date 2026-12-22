import {
  accounts,
  activityLogEntries,
  and,
  consents,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_CONSENT_NOTE_LENGTH, recordOptIn } from "./record-opt-in.js";
import { sendTransactional } from "./send-transactional.js";
import { suppressAddress } from "./suppress-address.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const actor = { type: "person" as const, id: "mem_example" };

describe("recordOptIn", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  const email = () => `reader${++counter}@example.org`;
  const findContact = async (accountId: string, address: string) => {
    const [row] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.accountId, accountId), eq(contacts.email, address)));
    return row;
  };
  const consentsFor = (accountId: string, contactId: string) =>
    db
      .select()
      .from(consents)
      .where(and(eq(consents.accountId, accountId), eq(consents.contactId, contactId)));
  const entriesFor = (targetId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.targetId, targetId));

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Opt-in A" }, { name: "Example Opt-in B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await db
      .insert(domains)
      .values({ accountId: a, name: "verified.example.com", status: "verified" });
  });

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("creates the contact, marks it subscribed and stores one consent row", async () => {
    const address = email();
    const result = await recordOptIn(db, {
      accountId: a,
      actor,
      email: address.toUpperCase(),
      source: "form",
      note: "  Ticked the box on the sign-up page.  ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.alreadySubscribed).toBe(false);
    expect(result.consentId).toMatch(/^cns_[0-9A-Za-z]{24}$/);

    const contact = await findContact(a, address);
    expect(contact?.id).toBe(result.contactId);
    expect(contact?.subscriptionStatus).toBe("subscribed");

    const rows = await consentsFor(a, result.contactId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe("form");
    expect(rows[0]?.note).toBe("Ticked the box on the sign-up page.");
  });

  it("moves an existing never-subscribed contact to subscribed", async () => {
    const address = email();
    // A transactional send makes the contact as never subscribed.
    const sent = await sendTransactional(
      db,
      {
        accountId: a,
        actor,
        from: "hello@verified.example.com",
        to: address,
        subject: "Example subject",
        text: "Example body.",
      },
      { bodies: makeMemoryBodyStore() },
    );
    expect(sent.ok).toBe(true);
    if (!sent.ok) return;
    expect((await findContact(a, address))?.subscriptionStatus).toBe("never_subscribed");

    const result = await recordOptIn(db, { accountId: a, actor, email: address, source: "api" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.contactId).toBe(sent.contactId);
    expect((await findContact(a, address))?.subscriptionStatus).toBe("subscribed");
  });

  it("logs who did it, by ID, and never holds the address", async () => {
    const address = email();
    const result = await recordOptIn(db, { accountId: a, actor, email: address, source: "api" });
    expect(result.ok && result.consentId).toBeTruthy();
    if (!result.ok || result.consentId === null) return;
    const entries = await entriesFor(result.consentId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      accountId: a,
      actorType: "person",
      actorId: "mem_example",
      action: "contact.subscribed",
      targetType: "consent",
    });
    expect(JSON.stringify(entries)).not.toContain(address);
  });

  it("adds no second row when the contact is already subscribed", async () => {
    const address = email();
    const first = await recordOptIn(db, { accountId: a, actor, email: address, source: "api" });
    const second = await recordOptIn(db, { accountId: a, actor, email: address, source: "form" });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.alreadySubscribed).toBe(true);
    expect(second.consentId).toBeNull();
    expect(second.contactId).toBe(first.contactId);
    const rows = await consentsFor(a, first.contactId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe("api");
  });

  it("stores one consent row when five calls arrive at once", async () => {
    const address = email();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        recordOptIn(db, { accountId: a, actor, email: address, source: "api" }),
      ),
    );
    for (const result of results) expect(result.ok).toBe(true);
    const contact = await findContact(a, address);
    expect(contact).toBeDefined();
    if (!contact) return;
    expect(await consentsFor(a, contact.id)).toHaveLength(1);
    expect(results.filter((result) => result.ok && !result.alreadySubscribed)).toHaveLength(1);
  });

  it("refuses a suppressed address and saves nothing", async () => {
    const address = email();
    await suppressAddress(db, { accountId: a, actor, email: address, reason: "bounce" });
    const result = await recordOptIn(db, { accountId: a, actor, email: address, source: "api" });
    expect(result).toMatchObject({ ok: false, error: { code: "recipient_suppressed" } });
    expect(await findContact(a, address)).toBeUndefined();
  });

  it("does not bring back a contact who unsubscribed", async () => {
    const address = email();
    const first = await recordOptIn(db, { accountId: a, actor, email: address, source: "api" });
    expect(first.ok).toBe(true);
    await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
    expect((await findContact(a, address))?.subscriptionStatus).toBe("unsubscribed");

    const again = await recordOptIn(db, { accountId: a, actor, email: address, source: "form" });
    expect(again).toMatchObject({ ok: false, error: { code: "recipient_suppressed" } });
    expect((await findContact(a, address))?.subscriptionStatus).toBe("unsubscribed");
  });

  it("keeps accounts apart", async () => {
    const address = email();
    await suppressAddress(db, { accountId: b, actor, email: address, reason: "complaint" });
    const result = await recordOptIn(db, { accountId: a, actor, email: address, source: "api" });
    expect(result.ok).toBe(true);
    expect(await findContact(b, address)).toBeUndefined();
  });

  it("refuses a bad address and saves nothing", async () => {
    const result = await recordOptIn(db, {
      accountId: a,
      actor,
      email: "not-an-address",
      source: "api",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_email", field: "email" } });
  });

  it("refuses a note that is too long", async () => {
    const address = email();
    const result = await recordOptIn(db, {
      accountId: a,
      actor,
      email: address,
      source: "api",
      note: "x".repeat(MAX_CONSENT_NOTE_LENGTH + 1),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_note", field: "note" } });
    expect(await findContact(a, address)).toBeUndefined();
  });

  it("stores no note when the note is blank", async () => {
    const result = await recordOptIn(db, {
      accountId: a,
      actor,
      email: email(),
      source: "import",
      note: "   ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((await consentsFor(a, result.contactId))[0]?.note).toBeNull();
  });
});
