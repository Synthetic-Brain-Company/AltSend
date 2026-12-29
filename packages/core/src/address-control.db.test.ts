import {
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  contacts,
  createDb,
  eq,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { blockAddressAs, unsubscribeContactAs } from "./address-control.js";
import type { KeyCaller } from "./api-keys.js";
import { suppressAddress } from "./suppress-address.js";
import { upsertContactAs } from "./upsert-contact.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const WRITE: KeyCaller["scopes"] = ["contacts:write"];
const RUN = Math.random().toString(36).slice(2, 8);

describe("address control (D-108)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Address Control ${RUN} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }
  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = WRITE,
    extra: Partial<KeyCaller> = {},
  ): KeyCaller => ({ kind: "key", accountId, keyId: "key_example", scopes, ...extra });
  const address = () => `person${RUN}${++counter}@example.org`;
  const suppressionsOf = (accountId: string) =>
    db.select().from(suppressions).where(eq(suppressions.accountId, accountId));
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  async function makeContact(accountId: string, email = address()) {
    const made = await upsertContactAs(db, caller(accountId), { email });
    if (!made.ok) throw new Error("Setup failed.");
    return made.contact;
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("blockAddressAs", () => {
    it("blocks all mail to the address, with the reason manual", async () => {
      const accountId = await makeAccount();
      const email = address();
      const result = await blockAddressAs(db, caller(accountId), { email });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.created).toBe(true);
      expect(result.suppression).toMatchObject({ email, reason: "manual", scope: "all" });
      expect(result.suppression.id).toMatch(/^sup_[0-9A-Za-z]{24}$/);
      expect(result.suppression.createdAt).toBeInstanceOf(Date);
      const rows = await suppressionsOf(accountId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: result.suppression.id, reason: "manual", scope: "all" });
    });

    it("writes the address in lower case, trimmed", async () => {
      const accountId = await makeAccount();
      const email = address();
      const result = await blockAddressAs(db, caller(accountId), {
        email: `  ${email.toUpperCase()}  `,
      });
      expect(result.ok && result.suppression.email).toBe(email);
    });

    it("is safe to repeat: the second call gives the same row and says it was not created", async () => {
      const accountId = await makeAccount();
      const email = address();
      const first = await blockAddressAs(db, caller(accountId), { email });
      const second = await blockAddressAs(db, caller(accountId), { email });
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(second.created).toBe(false);
      expect(second.suppression.id).toBe(first.suppression.id);
      expect(await suppressionsOf(accountId)).toHaveLength(1);
      const added = (await logOf(accountId)).filter((e) => e.action === "address.suppressed");
      expect(added).toHaveLength(1);
    });

    it("widens an earlier unsubscribe to all mail, and the reason becomes manual", async () => {
      const accountId = await makeAccount();
      const email = address();
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email,
        reason: "unsubscribe",
      });
      const result = await blockAddressAs(db, caller(accountId), { email });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.created).toBe(false);
      expect(result.suppression).toMatchObject({ reason: "manual", scope: "all" });
    });

    it("keeps a bounce as it is: all mail, reason bounce", async () => {
      const accountId = await makeAccount();
      const email = address();
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email,
        reason: "bounce",
      });
      const result = await blockAddressAs(db, caller(accountId), { email });
      expect(result.ok && result.suppression).toMatchObject({ reason: "bounce", scope: "all" });
    });

    it("logs the block by the key, with the row ID and no address", async () => {
      const accountId = await makeAccount();
      const email = address();
      const result = await blockAddressAs(db, caller(accountId), { email });
      if (!result.ok) throw new Error("Setup failed.");
      const entries = await logOf(accountId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorType: "key",
        actorId: "key_example",
        action: "address.suppressed",
        targetType: "suppression",
        targetId: result.suppression.id,
      });
      expect(JSON.stringify(entries)).not.toContain("@example.org");
    });

    it("refuses a key without the contacts:write scope, and changes nothing", async () => {
      const accountId = await makeAccount();
      const result = await blockAddressAs(db, caller(accountId, ["contacts:read"]), {
        email: address(),
      });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot block addresses. Use a key with the contacts:write scope.",
        },
      });
      expect(await suppressionsOf(accountId)).toHaveLength(0);
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it.each(["", "not an address", "a@b", "two@example.org three@example.org"])(
      "refuses the address %j and changes nothing",
      async (email) => {
        const accountId = await makeAccount();
        const result = await blockAddressAs(db, caller(accountId), { email });
        expect(result).toEqual({
          ok: false,
          error: {
            code: "invalid_email",
            message: "The email address is not valid. Fix it and try again.",
            field: "email",
          },
        });
        expect(await suppressionsOf(accountId)).toHaveLength(0);
      },
    );

    it("stops a key that reached its daily limit", async () => {
      const accountId = await makeAccount();
      const limited = caller(accountId, WRITE, { dailyWriteLimit: 1 });
      const first = await blockAddressAs(db, limited, { email: address() });
      expect(first.ok).toBe(true);
      const second = await blockAddressAs(db, limited, { email: address() });
      expect(second.ok).toBe(false);
      expect(!second.ok && second.error.code).toBe("key_limit_reached");
      expect(await suppressionsOf(accountId)).toHaveLength(1);
    });

    it("does not touch the contact: the status stays, and a block shows in the suppression list only", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      await blockAddressAs(db, caller(accountId), { email: contact.email });
      const [row] = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.accountId, accountId), eq(contacts.id, contact.id)));
      expect(row?.subscriptionStatus).toBe("never_subscribed");
    });

    it("blocks in its own account only", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const email = address();
      await blockAddressAs(db, caller(first), { email });
      expect(await suppressionsOf(second)).toHaveLength(0);
      const again = await blockAddressAs(db, caller(second), { email });
      expect(again.ok && again.created).toBe(true);
    });
  });

  describe("unsubscribeContactAs", () => {
    it("unsubscribes the contact and blocks marketing only", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const result = await unsubscribeContactAs(db, caller(accountId), { contactId: contact.id });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.created).toBe(true);
      expect(result.suppression).toMatchObject({
        email: contact.email,
        reason: "unsubscribe",
        scope: "marketing",
      });
      const [row] = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.accountId, accountId), eq(contacts.id, contact.id)));
      expect(row?.subscriptionStatus).toBe("unsubscribed");
    });

    it("logs the contact change and the block by the key, with IDs and no address", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const result = await unsubscribeContactAs(db, caller(accountId), { contactId: contact.id });
      if (!result.ok) throw new Error("Setup failed.");
      const entries = (await logOf(accountId)).filter((e) => e.action !== "contact.created");
      expect(entries.map((e) => e.action).sort()).toEqual([
        "address.suppressed",
        "contact.unsubscribed",
      ]);
      for (const entry of entries) {
        expect(entry).toMatchObject({ actorType: "key", actorId: "key_example" });
      }
      expect(entries.find((e) => e.action === "address.suppressed")?.targetId).toBe(
        result.suppression.id,
      );
      expect(entries.find((e) => e.action === "contact.unsubscribed")?.targetId).toBe(contact.id);
      expect(JSON.stringify(entries)).not.toContain("@example.org");
    });

    it("is safe to repeat", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const first = await unsubscribeContactAs(db, caller(accountId), { contactId: contact.id });
      const second = await unsubscribeContactAs(db, caller(accountId), { contactId: contact.id });
      if (!first.ok || !second.ok) throw new Error("Setup failed.");
      expect(second.created).toBe(false);
      expect(second.suppression.id).toBe(first.suppression.id);
      expect(await suppressionsOf(accountId)).toHaveLength(1);
      const changed = (await logOf(accountId)).filter((e) => e.action === "contact.unsubscribed");
      expect(changed).toHaveLength(1);
    });

    it("never widens a block: a bounced contact stays blocked for all mail", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email: contact.email,
        reason: "bounce",
      });
      const result = await unsubscribeContactAs(db, caller(accountId), { contactId: contact.id });
      expect(result.ok && result.suppression).toMatchObject({ reason: "bounce", scope: "all" });
      expect(result.ok && result.created).toBe(false);
    });

    it("answers contact_not_found for another account's contact, and changes nothing", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const contact = await makeContact(theirs);
      const result = await unsubscribeContactAs(db, caller(mine), { contactId: contact.id });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "contact_not_found",
          message: "No contact with this ID. Check the ID and try again.",
          field: "id",
        },
      });
      expect(await suppressionsOf(theirs)).toHaveLength(0);
      const [row] = await db.select().from(contacts).where(eq(contacts.id, contact.id));
      expect(row?.subscriptionStatus).toBe("never_subscribed");
    });

    it.each(["", "ctc_short", "ctc_abcdefghijklmnopqrstuvw!", "sup_abcdefghijklmnopqrstuvwx"])(
      "answers contact_not_found for the ID %j",
      async (contactId) => {
        const accountId = await makeAccount();
        const result = await unsubscribeContactAs(db, caller(accountId), { contactId });
        expect(!result.ok && result.error.code).toBe("contact_not_found");
      },
    );

    it("answers contact_not_found for an ID that looks right but does not exist", async () => {
      const accountId = await makeAccount();
      const result = await unsubscribeContactAs(db, caller(accountId), {
        contactId: "ctc_abcdefghijklmnopqrstuvwx",
      });
      expect(!result.ok && result.error.code).toBe("contact_not_found");
    });

    it("refuses a key without the contacts:write scope before it looks at the ID", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const result = await unsubscribeContactAs(db, caller(accountId, ["contacts:read"]), {
        contactId: contact.id,
      });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message:
            "This API key cannot unsubscribe contacts. Use a key with the contacts:write scope.",
        },
      });
      const noScopeBadId = await unsubscribeContactAs(db, caller(accountId, ["contacts:read"]), {
        contactId: "nonsense",
      });
      expect(!noScopeBadId.ok && noScopeBadId.error.code).toBe("missing_scope");
      expect(await suppressionsOf(accountId)).toHaveLength(0);
    });

    it("stops a key that reached its daily limit, and changes nothing", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const limited = caller(accountId, WRITE, { dailyWriteLimit: 0 });
      const result = await unsubscribeContactAs(db, limited, { contactId: contact.id });
      expect(!result.ok && result.error.code).toBe("key_limit_reached");
      expect(await suppressionsOf(accountId)).toHaveLength(0);
    });
  });
});
