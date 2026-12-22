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

const actor = { type: "system" as const };

describe("suppressAddress", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  const email = () => `person${++counter}@example.org`;
  const findSuppressions = (accountId: string, address: string) =>
    db
      .select()
      .from(suppressions)
      .where(and(eq(suppressions.accountId, accountId), eq(suppressions.email, address)));
  const findContact = async (accountId: string, address: string) => {
    const [row] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.accountId, accountId), eq(contacts.email, address)));
    return row;
  };
  const entriesFor = (targetId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.targetId, targetId));

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Suppress A" }, { name: "Example Suppress B" }])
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
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("saves the suppression in lower case and logs it without the address", async () => {
    const address = email();
    const result = await suppressAddress(db, {
      accountId: a,
      actor: { type: "key", id: "key_example" },
      email: address.toUpperCase(),
      reason: "bounce",
    });
    expect(result).toMatchObject({ ok: true, alreadySuppressed: false });
    if (!result.ok) return;

    const [row] = await findSuppressions(a, address);
    expect(row).toMatchObject({ id: result.suppressionId, reason: "bounce" });
    const entries = await entriesFor(result.suppressionId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorType: "key",
      actorId: "key_example",
      action: "address.suppressed",
      targetType: "suppression",
    });
    expect(JSON.stringify(entries)).not.toContain("@");
  });

  it("is safe to repeat: one row, the first reason stays, one log entry", async () => {
    const address = email();
    const first = await suppressAddress(db, {
      accountId: a,
      actor,
      email: address,
      reason: "bounce",
    });
    const second = await suppressAddress(db, {
      accountId: a,
      actor,
      email: address,
      reason: "manual",
    });
    if (!first.ok || !second.ok) throw new Error("Both calls should work.");
    expect(second).toMatchObject({ alreadySuppressed: true, suppressionId: first.suppressionId });
    const rows = await findSuppressions(a, address);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe("bounce");
    expect(await entriesFor(first.suppressionId)).toHaveLength(1);
  });

  it("makes one suppression when called five times at once", async () => {
    const address = email();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        suppressAddress(db, { accountId: a, actor, email: address, reason: "complaint" }),
      ),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.alreadySuppressed)).toHaveLength(1);
    expect(await findSuppressions(a, address)).toHaveLength(1);
  });

  it("marks an existing contact unsubscribed on an unsubscribe, and logs the change", async () => {
    const address = email();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: a, email: address, subscriptionStatus: "subscribed" })
      .returning();
    if (!contact) throw new Error("Setup failed.");

    const result = await suppressAddress(db, {
      accountId: a,
      actor,
      email: address,
      reason: "unsubscribe",
    });
    expect(result.ok).toBe(true);
    expect((await findContact(a, address))?.subscriptionStatus).toBe("unsubscribed");
    const entries = await entriesFor(contact.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.action).toBe("contact.unsubscribed");
  });

  it("does not create a contact for an address it does not know", async () => {
    const address = email();
    await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
    expect(await findContact(a, address)).toBeUndefined();
  });

  it.each(["bounce", "complaint", "manual"] as const)(
    "leaves the contact status alone on a %s",
    async (reason) => {
      const address = email();
      await db
        .insert(contacts)
        .values({ accountId: a, email: address, subscriptionStatus: "subscribed" });
      await suppressAddress(db, { accountId: a, actor, email: address, reason });
      expect((await findContact(a, address))?.subscriptionStatus).toBe("subscribed");
    },
  );

  it("does not log a contact change twice when the contact is already unsubscribed", async () => {
    const address = email();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: a, email: address, subscriptionStatus: "subscribed" })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
    await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
    expect(await entriesFor(contact.id)).toHaveLength(1);
  });

  it("only touches the given account", async () => {
    const address = email();
    await db
      .insert(contacts)
      .values({ accountId: b, email: address, subscriptionStatus: "subscribed" });
    await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
    expect(await findSuppressions(b, address)).toHaveLength(0);
    expect((await findContact(b, address))?.subscriptionStatus).toBe("subscribed");
  });

  it("refuses an address that is not valid", async () => {
    const result = await suppressAddress(db, {
      accountId: a,
      actor,
      email: "nope",
      reason: "manual",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_email", field: "email" } });
  });

  it("makes sendTransactional refuse the address afterwards", async () => {
    const address = email();
    const before = await sendTransactional(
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
    expect(before.ok).toBe(true);

    await suppressAddress(db, { accountId: a, actor, email: address, reason: "complaint" });
    const after = await sendTransactional(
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
    expect(after).toMatchObject({ ok: false, error: { code: "recipient_suppressed" } });
  });

  describe("scope (D-016, D-017)", () => {
    const sendTo = (to: string) =>
      sendTransactional(
        db,
        {
          accountId: a,
          actor,
          from: "hello@verified.example.com",
          to,
          subject: "Example subject",
          text: "Example body.",
        },
        { bodies: makeMemoryBodyStore() },
      );

    it.each([
      ["unsubscribe", "marketing"],
      ["bounce", "all"],
      ["complaint", "all"],
      ["manual", "all"],
    ] as const)("the reason %s blocks %s", async (reason, scope) => {
      const address = email();
      await suppressAddress(db, { accountId: a, actor, email: address, reason });
      const rows = await findSuppressions(a, address);
      expect(rows[0]).toMatchObject({ reason, scope });
    });

    it("lets a transactional email through after an unsubscribe", async () => {
      const address = email();
      await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
      const result = await sendTo(address);
      expect(result.ok).toBe(true);
    });

    it("widens an unsubscribe to all mail when a bounce follows, and blocks transactional", async () => {
      const address = email();
      const first = await suppressAddress(db, {
        accountId: a,
        actor,
        email: address,
        reason: "unsubscribe",
      });
      if (!first.ok) throw new Error("The first call should work.");
      const second = await suppressAddress(db, {
        accountId: a,
        actor,
        email: address,
        reason: "bounce",
      });
      expect(second).toMatchObject({ ok: true, suppressionId: first.suppressionId });
      const rows = await findSuppressions(a, address);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ reason: "bounce", scope: "all" });
      expect(await sendTo(address)).toMatchObject({
        ok: false,
        error: { code: "recipient_suppressed" },
      });
      const actions = (await entriesFor(first.suppressionId)).map((entry) => entry.action);
      expect(actions.sort()).toEqual(["address.suppressed", "address.suppression_widened"]);
    });

    it("keeps all mail blocked when an unsubscribe follows a bounce", async () => {
      const address = email();
      await suppressAddress(db, { accountId: a, actor, email: address, reason: "bounce" });
      await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
      const rows = await findSuppressions(a, address);
      expect(rows[0]).toMatchObject({ reason: "bounce", scope: "all" });
      expect(await sendTo(address)).toMatchObject({ ok: false });
    });

    it("ends with all mail blocked when an unsubscribe and a bounce arrive at once", async () => {
      const address = email();
      const reasons = ["unsubscribe", "bounce", "unsubscribe", "complaint", "unsubscribe"] as const;
      const results = await Promise.all(
        reasons.map((reason) =>
          suppressAddress(db, { accountId: a, actor, email: address, reason }),
        ),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      const rows = await findSuppressions(a, address);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.scope).toBe("all");
    });

    it("keeps marketing only when the same address unsubscribes twice", async () => {
      const address = email();
      await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
      await suppressAddress(db, { accountId: a, actor, email: address, reason: "unsubscribe" });
      const rows = await findSuppressions(a, address);
      expect(rows[0]).toMatchObject({ reason: "unsubscribe", scope: "marketing" });
      expect((await sendTo(address)).ok).toBe(true);
    });

    it("does not log a widening when nothing changes", async () => {
      const address = email();
      const first = await suppressAddress(db, {
        accountId: a,
        actor,
        email: address,
        reason: "complaint",
      });
      if (!first.ok) throw new Error("The first call should work.");
      await suppressAddress(db, { accountId: a, actor, email: address, reason: "bounce" });
      await suppressAddress(db, { accountId: a, actor, email: address, reason: "bounce" });
      expect(await entriesFor(first.suppressionId)).toHaveLength(1);
    });
  });
});
