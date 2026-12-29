import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  eq,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { blockAddressesAs, MAX_BULK_ADDRESSES, unsubscribeContactsAs } from "./address-bulk.js";
import type { KeyCaller } from "./api-keys.js";
import { suppressAddress } from "./suppress-address.js";
import { upsertContactAs } from "./upsert-contact.js";

// Bulk block and bulk unsubscribe (D-111). Needs a migrated Postgres. Run `pnpm db:migrate:local`,
// then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const WRITE: KeyCaller["scopes"] = ["contacts:write"];
const RUN = Math.random().toString(36).slice(2, 8);

describe("bulk address control (D-111)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Bulk Control ${RUN} ${++counter}` })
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

  describe("blockAddressesAs", () => {
    it("blocks every address for all mail, with the reason manual", async () => {
      const accountId = await makeAccount();
      const emails = [address(), address(), address()];
      const result = await blockAddressesAs(db, caller(accountId), { emails });
      expect(result).toEqual({ ok: true, total: 3, created: 3, alreadyBlocked: 0 });
      const rows = await suppressionsOf(accountId);
      expect(rows.map((r) => r.email).sort()).toEqual([...emails].sort());
      for (const row of rows) expect(row).toMatchObject({ reason: "manual", scope: "all" });
    });

    it("counts different spellings of one address once", async () => {
      const accountId = await makeAccount();
      const email = address();
      const result = await blockAddressesAs(db, caller(accountId), {
        emails: [email, `  ${email.toUpperCase()} `, email],
      });
      expect(result).toEqual({ ok: true, total: 1, created: 1, alreadyBlocked: 0 });
      expect(await suppressionsOf(accountId)).toHaveLength(1);
    });

    it("is safe to repeat: the second call blocks nothing new", async () => {
      const accountId = await makeAccount();
      const emails = [address(), address()];
      await blockAddressesAs(db, caller(accountId), { emails });
      const again = await blockAddressesAs(db, caller(accountId), { emails });
      expect(again).toEqual({ ok: true, total: 2, created: 0, alreadyBlocked: 2 });
      expect(await suppressionsOf(accountId)).toHaveLength(2);
      const added = (await logOf(accountId)).filter((e) => e.action === "address.suppressed");
      expect(added).toHaveLength(2);
    });

    it("counts a new address and an old one apart", async () => {
      const accountId = await makeAccount();
      const old = address();
      await blockAddressesAs(db, caller(accountId), { emails: [old] });
      const result = await blockAddressesAs(db, caller(accountId), { emails: [old, address()] });
      expect(result).toEqual({ ok: true, total: 2, created: 1, alreadyBlocked: 1 });
    });

    it("widens an earlier unsubscribe to all mail and keeps a bounce as it is", async () => {
      const accountId = await makeAccount();
      const unsubscribed = address();
      const bounced = address();
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email: unsubscribed,
        reason: "unsubscribe",
      });
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email: bounced,
        reason: "bounce",
      });
      const result = await blockAddressesAs(db, caller(accountId), {
        emails: [unsubscribed, bounced],
      });
      expect(result).toEqual({ ok: true, total: 2, created: 0, alreadyBlocked: 2 });
      const rows = await suppressionsOf(accountId);
      expect(rows.find((r) => r.email === unsubscribed)).toMatchObject({
        reason: "manual",
        scope: "all",
      });
      expect(rows.find((r) => r.email === bounced)).toMatchObject({
        reason: "bounce",
        scope: "all",
      });
    });

    it("logs each new block by the key, with the row ID and no address", async () => {
      const accountId = await makeAccount();
      await blockAddressesAs(db, caller(accountId), { emails: [address(), address()] });
      const entries = await logOf(accountId);
      expect(entries).toHaveLength(2);
      const rows = await suppressionsOf(accountId);
      for (const entry of entries) {
        expect(entry).toMatchObject({
          actorType: "key",
          actorId: "key_example",
          action: "address.suppressed",
          targetType: "suppression",
        });
        expect(rows.map((r) => r.id)).toContain(entry.targetId);
      }
      expect(JSON.stringify(entries)).not.toContain("@example.org");
    });

    it("refuses the whole call when one address is not valid, names its position, and blocks nothing", async () => {
      const accountId = await makeAccount();
      const result = await blockAddressesAs(db, caller(accountId), {
        emails: [address(), address(), "not an address", address()],
      });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "invalid_email",
          message:
            "The email address at position 2 is not valid. Fix it and try again. Nothing was blocked.",
          field: "emails.2",
        },
      });
      expect(await suppressionsOf(accountId)).toHaveLength(0);
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it.each([
      ["no address", 0],
      ["too many addresses", MAX_BULK_ADDRESSES + 1],
    ])("refuses %s", async (_name, count) => {
      const accountId = await makeAccount();
      const emails = Array.from({ length: count }, () => address());
      const result = await blockAddressesAs(db, caller(accountId), { emails });
      expect(!result.ok && result.error).toMatchObject({
        code: "invalid_import",
        field: "emails",
      });
      expect(await suppressionsOf(accountId)).toHaveLength(0);
    });

    it("takes the most addresses it allows", async () => {
      const accountId = await makeAccount();
      const emails = Array.from({ length: MAX_BULK_ADDRESSES }, () => address());
      const result = await blockAddressesAs(db, caller(accountId), { emails });
      expect(result).toEqual({
        ok: true,
        total: MAX_BULK_ADDRESSES,
        created: MAX_BULK_ADDRESSES,
        alreadyBlocked: 0,
      });
    });

    it("refuses a key without the contacts:write scope, and changes nothing", async () => {
      const accountId = await makeAccount();
      const result = await blockAddressesAs(db, caller(accountId, ["contacts:read"]), {
        emails: [address()],
      });
      expect(!result.ok && result.error).toEqual({
        code: "missing_scope",
        message: "This API key cannot block addresses. Use a key with the contacts:write scope.",
      });
      expect(await suppressionsOf(accountId)).toHaveLength(0);
    });

    it("stops a key that reached its daily limit", async () => {
      const accountId = await makeAccount();
      const result = await blockAddressesAs(db, caller(accountId, WRITE, { dailyWriteLimit: 0 }), {
        emails: [address()],
      });
      expect(!result.ok && result.error.code).toBe("key_limit_reached");
      expect(await suppressionsOf(accountId)).toHaveLength(0);
    });

    it("blocks only inside the account of the key", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const email = address();
      await blockAddressesAs(db, caller(mine), { emails: [email] });
      expect(await suppressionsOf(theirs)).toHaveLength(0);
      const theirResult = await blockAddressesAs(db, caller(theirs), { emails: [email] });
      expect(theirResult).toEqual({ ok: true, total: 1, created: 1, alreadyBlocked: 0 });
    });
  });

  describe("unsubscribeContactsAs", () => {
    it("stops marketing for every contact, with the reason unsubscribe", async () => {
      const accountId = await makeAccount();
      const one = await makeContact(accountId);
      const two = await makeContact(accountId);
      const result = await unsubscribeContactsAs(db, caller(accountId), {
        contactIds: [one.id, two.id],
      });
      expect(result).toEqual({ ok: true, total: 2, created: 2, alreadyBlocked: 0 });
      const rows = await suppressionsOf(accountId);
      expect(rows.map((r) => r.email).sort()).toEqual([one.email, two.email].sort());
      for (const row of rows)
        expect(row).toMatchObject({ reason: "unsubscribe", scope: "marketing" });
    });

    it("counts the same ID twice once, and is safe to repeat", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const first = await unsubscribeContactsAs(db, caller(accountId), {
        contactIds: [contact.id, contact.id],
      });
      expect(first).toEqual({ ok: true, total: 1, created: 1, alreadyBlocked: 0 });
      const second = await unsubscribeContactsAs(db, caller(accountId), {
        contactIds: [contact.id],
      });
      expect(second).toEqual({ ok: true, total: 1, created: 0, alreadyBlocked: 1 });
      expect(await suppressionsOf(accountId)).toHaveLength(1);
    });

    it("never narrows: a contact that is blocked for all mail stays blocked for all mail", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      await blockAddressesAs(db, caller(accountId), { emails: [contact.email] });
      const result = await unsubscribeContactsAs(db, caller(accountId), {
        contactIds: [contact.id],
      });
      expect(result).toEqual({ ok: true, total: 1, created: 0, alreadyBlocked: 1 });
      const [row] = await suppressionsOf(accountId);
      expect(row).toMatchObject({ reason: "manual", scope: "all" });
    });

    it("logs each new unsubscribe by the key, with no address", async () => {
      const accountId = await makeAccount();
      const one = await makeContact(accountId);
      const two = await makeContact(accountId);
      await unsubscribeContactsAs(db, caller(accountId), { contactIds: [one.id, two.id] });
      const entries = await logOf(accountId);
      const added = entries.filter((e) => e.action === "address.suppressed");
      expect(added).toHaveLength(2);
      for (const entry of added) {
        expect(entry).toMatchObject({ actorType: "key", actorId: "key_example" });
      }
      expect(JSON.stringify(entries)).not.toContain("@example.org");
    });

    it("refuses the whole call when one ID is not a contact of this account, and changes nothing", async () => {
      const accountId = await makeAccount();
      const otherAccount = await makeAccount();
      const mine = await makeContact(accountId);
      const theirs = await makeContact(otherAccount);
      const result = await unsubscribeContactsAs(db, caller(accountId), {
        contactIds: [mine.id, theirs.id],
      });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "contact_not_found",
          message:
            "No contact with the ID at position 1 in your account. Check the ID and try again. Nothing was changed.",
          field: "contactIds.1",
        },
      });
      expect(await suppressionsOf(accountId)).toHaveLength(0);
      expect(await suppressionsOf(otherAccount)).toHaveLength(0);
    });

    it("gives the same answer for an ID of another account and one that does not exist", async () => {
      const accountId = await makeAccount();
      const theirs = await makeContact(await makeAccount());
      const other = await unsubscribeContactsAs(db, caller(accountId), { contactIds: [theirs.id] });
      const unknown = await unsubscribeContactsAs(db, caller(accountId), {
        contactIds: [`ctc_${"z".repeat(24)}`],
      });
      expect(other).toEqual(unknown);
      expect(!other.ok && other.error.code).toBe("contact_not_found");
    });

    it.each(["nonsense", "ctc_short", `ctc_${"a".repeat(23)}-`, `msg_${"a".repeat(24)}`])(
      "refuses the ID %j",
      async (id) => {
        const accountId = await makeAccount();
        const result = await unsubscribeContactsAs(db, caller(accountId), { contactIds: [id] });
        expect(!result.ok && result.error).toMatchObject({
          code: "contact_not_found",
          field: "contactIds.0",
        });
      },
    );

    it.each([
      ["no ID", 0],
      ["too many IDs", MAX_BULK_ADDRESSES + 1],
    ])("refuses %s", async (_name, count) => {
      const accountId = await makeAccount();
      const contactIds = Array.from({ length: count }, () => `ctc_${"a".repeat(24)}`);
      const result = await unsubscribeContactsAs(db, caller(accountId), { contactIds });
      expect(!result.ok && result.error).toMatchObject({
        code: "invalid_import",
        field: "contactIds",
      });
    });

    it("refuses a key without the contacts:write scope", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const result = await unsubscribeContactsAs(db, caller(accountId, ["contacts:read"]), {
        contactIds: [contact.id],
      });
      expect(!result.ok && result.error).toEqual({
        code: "missing_scope",
        message:
          "This API key cannot unsubscribe contacts. Use a key with the contacts:write scope.",
      });
      expect(await suppressionsOf(accountId)).toHaveLength(0);
    });

    it("stops a key that reached its daily limit", async () => {
      const accountId = await makeAccount();
      const contact = await makeContact(accountId);
      const result = await unsubscribeContactsAs(
        db,
        caller(accountId, WRITE, { dailyWriteLimit: 0 }),
        { contactIds: [contact.id] },
      );
      expect(!result.ok && result.error.code).toBe("key_limit_reached");
    });
  });
});
