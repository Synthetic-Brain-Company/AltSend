import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  consents,
  contacts,
  createDb,
  eq,
  inArray,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { deleteContactAs, IMPORT_APPROVAL_THRESHOLD, importContactsAs } from "./contact-changes.js";
import { MAX_ATTRIBUTES } from "./contact-details.js";
import { changeContactDetailsAs } from "./contact-update.js";
import type { PersonCaller } from "./person-caller.js";
import { getContactAs, listContactsAs } from "./read-contacts.js";
import { upsertContactAs } from "./upsert-contact.js";

// The details of a contact (D-124): saved with a contact, changed, imported and read. Needs a
// migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = [
  "contacts:read",
  "contacts:write",
  "contacts:subscribe",
  "contacts:delete",
];

describe("contact details", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function setup(scopes: ApiKeyScope[] = ALL, controls: Record<string, unknown> = {}) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Contact Details ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const key = await makeKey(account.id, scopes, controls);
    return { accountId: account.id, key };
  }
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
  type Setup = Awaited<ReturnType<typeof setup>>;
  const email = (tag: string) => `${tag}-${run}-${++counter}@example.org`;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  async function add(s: Setup, input: Record<string, unknown> = {}) {
    const result = await upsertContactAs(db, s.key, { email: email("c"), ...input });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}.`);
    return result.contact;
  }
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(contacts).where(eq(contacts.id, id));
    if (!row) throw new Error("The contact is gone.");
    return row;
  };
  // Only the entries about contacts. The key that the test made has its own entry.
  const logOf = async (accountId: string) =>
    (
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId))
    ).filter((entry) => entry.action.startsWith("contact."));

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(consents).where(inArray(consents.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("a new contact", () => {
    it("has no details, and an empty object for the fields", async () => {
      const s = await setup();
      const contact = await add(s);
      expect(await rowOf(contact.id)).toMatchObject({
        firstName: null,
        lastName: null,
        attributes: {},
      });
    });

    it("saves the details that the upsert sends, trimmed", async () => {
      const s = await setup();
      const contact = await add(s, {
        firstName: " Ada ",
        lastName: "Lovelace",
        attributes: { plan: "pro", old: null },
      });
      expect(await rowOf(contact.id)).toMatchObject({
        firstName: "Ada",
        lastName: "Lovelace",
        attributes: { plan: "pro" },
      });
    });

    it("logs one contact.created entry, with no value in it", async () => {
      const s = await setup();
      const contact = await add(s, { firstName: "Zelda", attributes: { plan: "secretplan" } });
      const entries = await logOf(s.accountId);
      expect(entries.map((entry) => entry.action)).toEqual(["contact.created"]);
      expect(entries[0]?.targetId).toBe(contact.id);
      expect(JSON.stringify(entries)).not.toMatch(/Zelda|secretplan/);
    });

    it("saves nothing when a detail is not valid, not even the contact", async () => {
      const s = await setup();
      const address = email("bad");
      const result = await upsertContactAs(db, s.key, { email: address, firstName: "a\nb" });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_name" } });
      const found = await db.select().from(contacts).where(eq(contacts.email, address));
      expect(found).toEqual([]);
      expect(await logOf(s.accountId)).toEqual([]);
    });

    it("checks the details before the consent, so a bad detail records no opt-in", async () => {
      const s = await setup();
      const address = email("optin");
      const result = await upsertContactAs(db, s.key, {
        email: address,
        subscribe: true,
        consentNote: "Signup form",
        attributes: { Bad: "x" },
      });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_attributes" } });
      expect(await db.select().from(contacts).where(eq(contacts.email, address))).toEqual([]);
    });
  });

  describe("a contact that exists", () => {
    it("is changed by an upsert only in the fields that were sent", async () => {
      const s = await setup();
      const contact = await add(s, {
        firstName: "Ada",
        lastName: "Lovelace",
        attributes: { plan: "free", city: "Oslo" },
      });
      const again = await upsertContactAs(db, s.key, {
        email: contact.email,
        attributes: { plan: "pro" },
      });
      expect(again).toMatchObject({ ok: true, created: false });
      expect(await rowOf(contact.id)).toMatchObject({
        firstName: "Ada",
        lastName: "Lovelace",
        attributes: { plan: "pro", city: "Oslo" },
      });
    });

    it("is not changed by an upsert with no details", async () => {
      const s = await setup();
      const contact = await add(s, { firstName: "Ada", attributes: { plan: "free" } });
      await upsertContactAs(db, s.key, { email: contact.email });
      expect(await rowOf(contact.id)).toMatchObject({
        firstName: "Ada",
        attributes: { plan: "free" },
      });
    });

    it("logs contact.updated once, and nothing when the same call is repeated", async () => {
      const s = await setup();
      const contact = await add(s);
      const input = { email: contact.email, firstName: "Ada" };
      await upsertContactAs(db, s.key, input);
      await upsertContactAs(db, s.key, input);
      const actions = (await logOf(s.accountId)).map((entry) => entry.action).sort();
      expect(actions).toEqual(["contact.created", "contact.updated"]);
    });

    it("keeps the contact and its fields when the new fields are too many", async () => {
      const s = await setup();
      const first = Object.fromEntries(
        Array.from({ length: MAX_ATTRIBUTES }, (_, i) => [`k${i}`, "v"]),
      );
      const contact = await add(s, { attributes: first });
      const result = await upsertContactAs(db, s.key, {
        email: contact.email,
        attributes: { extra: "x" },
      });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_attributes" } });
      expect((await rowOf(contact.id)).attributes).toEqual(first);
    });

    it("never changes the consent or the address", async () => {
      const s = await setup();
      const contact = await add(s, { subscribe: true, consentNote: "Signup form" });
      await upsertContactAs(db, s.key, { email: contact.email, firstName: "Ada" });
      expect(await rowOf(contact.id)).toMatchObject({
        email: contact.email,
        subscriptionStatus: "subscribed",
      });
    });
  });

  describe("changeContactDetailsAs", () => {
    it("sets a name and fields, and answers with the contact", async () => {
      const s = await setup();
      const contact = await add(s);
      const result = await changeContactDetailsAs(db, s.key, {
        contactId: contact.id,
        firstName: "Ada",
        attributes: { plan: "pro" },
      });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        contact: {
          id: contact.id,
          email: contact.email,
          firstName: "Ada",
          lastName: null,
          attributes: { plan: "pro" },
        },
      });
    });

    it("removes a name and a field with null", async () => {
      const s = await setup();
      const contact = await add(s, { firstName: "Ada", attributes: { plan: "pro", city: "Oslo" } });
      const result = await changeContactDetailsAs(db, s.key, {
        contactId: contact.id,
        firstName: null,
        attributes: { plan: null },
      });
      expect(result).toMatchObject({
        ok: true,
        contact: { firstName: null, attributes: { city: "Oslo" } },
      });
    });

    it("says changed: false, and logs nothing, when nothing is different", async () => {
      const s = await setup();
      const contact = await add(s, { firstName: "Ada", attributes: { plan: "pro" } });
      const before = (await logOf(s.accountId)).length;
      const result = await changeContactDetailsAs(db, s.key, {
        contactId: contact.id,
        firstName: "Ada",
        attributes: { plan: "pro", missing: null },
      });
      expect(result).toMatchObject({ ok: true, changed: false });
      expect((await logOf(s.accountId)).length).toBe(before);
    });

    it("says changed: false for a call with no fields", async () => {
      const s = await setup();
      const contact = await add(s);
      expect(await changeContactDetailsAs(db, s.key, { contactId: contact.id })).toMatchObject({
        ok: true,
        changed: false,
      });
    });

    it("logs contact.updated by the key, with the contact ID and no value", async () => {
      const s = await setup();
      const contact = await add(s);
      await changeContactDetailsAs(db, s.key, {
        contactId: contact.id,
        firstName: "Zelda",
        attributes: { plan: "secretplan" },
      });
      const updated = (await logOf(s.accountId)).filter((e) => e.action === "contact.updated");
      expect(updated).toHaveLength(1);
      expect(updated[0]).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "contact",
        targetId: contact.id,
      });
      expect(JSON.stringify(updated)).not.toMatch(/Zelda|secretplan/);
    });

    it("needs the contacts:write scope, and changes nothing without it", async () => {
      const s = await setup();
      const contact = await add(s);
      const reader = await makeKey(s.accountId, ["contacts:read"]);
      const result = await changeContactDetailsAs(db, reader, {
        contactId: contact.id,
        firstName: "Ada",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect((await rowOf(contact.id)).firstName).toBeNull();
    });

    it("gives contact_not_found for an ID that does not exist, and one that cannot be ours", async () => {
      const s = await setup();
      for (const contactId of ["ctc_abcdefghijklmnopqrstuvwx", "nope", "ctc_short"]) {
        expect(await changeContactDetailsAs(db, s.key, { contactId, firstName: "Ada" })).toEqual({
          ok: false,
          error: {
            code: "contact_not_found",
            message: "No contact with this ID. Check the ID and try again.",
            field: "id",
          },
        });
      }
    });

    it("gives contact_not_found for a contact of another account, and changes nothing there", async () => {
      const mine = await setup();
      const theirs = await setup();
      const contact = await add(theirs, { firstName: "Ada" });
      const result = await changeContactDetailsAs(db, mine.key, {
        contactId: contact.id,
        firstName: "Changed",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_not_found" } });
      expect((await rowOf(contact.id)).firstName).toBe("Ada");
      expect(await logOf(mine.accountId)).toEqual([]);
    });

    it("refuses a bad detail with its code, and changes nothing", async () => {
      const s = await setup();
      const contact = await add(s, { firstName: "Ada" });
      expect(
        await changeContactDetailsAs(db, s.key, { contactId: contact.id, firstName: "" }),
      ).toMatchObject({ ok: false, error: { code: "invalid_name", field: "firstName" } });
      expect(
        await changeContactDetailsAs(db, s.key, {
          contactId: contact.id,
          firstName: "Grace",
          attributes: { Plan: "x" },
        }),
      ).toMatchObject({ ok: false, error: { code: "invalid_attributes" } });
      expect((await rowOf(contact.id)).firstName).toBe("Ada");
    });

    it("refuses a result with too many fields, and keeps the old name too", async () => {
      const s = await setup();
      const fields = Object.fromEntries(
        Array.from({ length: MAX_ATTRIBUTES }, (_, i) => [`k${i}`, "v"]),
      );
      const contact = await add(s, { firstName: "Ada", attributes: fields });
      const result = await changeContactDetailsAs(db, s.key, {
        contactId: contact.id,
        firstName: "Grace",
        attributes: { extra: "x" },
      });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_attributes" } });
      expect(await rowOf(contact.id)).toMatchObject({ firstName: "Ada", attributes: fields });
    });

    it("counts a change against the daily limit of the key, and a repeat does not", async () => {
      const s = await setup(ALL, { dailyWriteLimit: 2 });
      const contact = await add(s);
      // The contact made above is one change (contact.created). One more is allowed.
      const first = await changeContactDetailsAs(db, s.key, {
        contactId: contact.id,
        firstName: "Ada",
      });
      expect(first).toMatchObject({ ok: true, changed: true });
      const second = await changeContactDetailsAs(db, s.key, {
        contactId: contact.id,
        firstName: "Grace",
      });
      expect(second).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      expect((await rowOf(contact.id)).firstName).toBe("Ada");
    });

    it("never changes the address, the consent or the suppression", async () => {
      const s = await setup();
      const contact = await add(s, { subscribe: true, consentNote: "Signup form" });
      await changeContactDetailsAs(db, s.key, { contactId: contact.id, firstName: "Ada" });
      expect(await rowOf(contact.id)).toMatchObject({
        email: contact.email,
        subscriptionStatus: "subscribed",
      });
    });

    it("merges two calls at the same moment, so neither field is lost", async () => {
      const s = await setup();
      const contact = await add(s);
      await Promise.all([
        changeContactDetailsAs(db, s.key, { contactId: contact.id, attributes: { a: "1" } }),
        changeContactDetailsAs(db, s.key, { contactId: contact.id, attributes: { b: "2" } }),
        changeContactDetailsAs(db, s.key, { contactId: contact.id, attributes: { c: "3" } }),
      ]);
      expect((await rowOf(contact.id)).attributes).toEqual({ a: "1", b: "2", c: "3" });
    });
  });

  describe("reading", () => {
    it("shows the details in the list and in one contact", async () => {
      const s = await setup();
      const contact = await add(s, {
        firstName: "Ada",
        lastName: "Lovelace",
        attributes: { plan: "pro" },
      });
      const list = await listContactsAs(db, s.key, {});
      expect(list).toMatchObject({
        ok: true,
        contacts: [
          { id: contact.id, firstName: "Ada", lastName: "Lovelace", attributes: { plan: "pro" } },
        ],
      });
      expect(await getContactAs(db, s.key, { contactId: contact.id })).toMatchObject({
        ok: true,
        contact: { firstName: "Ada", lastName: "Lovelace", attributes: { plan: "pro" } },
      });
    });

    it("never shows the details of another account", async () => {
      const mine = await setup();
      const theirs = await setup();
      const contact = await add(theirs, { firstName: "Ada" });
      expect(await getContactAs(db, mine.key, { contactId: contact.id })).toMatchObject({
        ok: false,
        error: { code: "contact_not_found" },
      });
      expect(JSON.stringify(await listContactsAs(db, mine.key, {}))).not.toContain("Ada");
    });
  });

  describe("import", () => {
    it("saves the details of a new contact", async () => {
      const s = await setup();
      const address = email("imp");
      const result = await importContactsAs(db, s.key, {
        contacts: [
          { email: address, firstName: "Ada", lastName: "Lovelace", attributes: { plan: "pro" } },
        ],
      });
      expect(result).toMatchObject({ ok: true, outcome: "imported", created: 1 });
      const [row] = await db.select().from(contacts).where(eq(contacts.email, address));
      expect(row).toMatchObject({
        firstName: "Ada",
        lastName: "Lovelace",
        attributes: { plan: "pro" },
      });
    });

    it("leaves a contact that exists as it is", async () => {
      const s = await setup();
      const contact = await add(s, { firstName: "Ada", attributes: { plan: "free" } });
      const result = await importContactsAs(db, s.key, {
        contacts: [{ email: contact.email, firstName: "Changed", attributes: { plan: "pro" } }],
      });
      expect(result).toMatchObject({ ok: true, existing: 1, created: 0 });
      expect(await rowOf(contact.id)).toMatchObject({
        firstName: "Ada",
        attributes: { plan: "free" },
      });
    });

    it("uses the first row of an address that comes twice", async () => {
      const s = await setup();
      const address = email("dup");
      await importContactsAs(db, s.key, {
        contacts: [
          { email: address, firstName: "First" },
          { email: address.toUpperCase(), firstName: "Second" },
        ],
      });
      const [row] = await db.select().from(contacts).where(eq(contacts.email, address));
      expect(row?.firstName).toBe("First");
    });

    it("refuses a bad detail, names its position, and imports nothing", async () => {
      const s = await setup();
      const good = email("good");
      const result = await importContactsAs(db, s.key, {
        contacts: [{ email: good }, { email: email("bad"), firstName: "a\nb" }],
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_name", field: "contacts.1.firstName" },
      });
      if (!result.ok) expect(result.error.message).toContain("position 1");
      expect(await db.select().from(contacts).where(eq(contacts.email, good))).toEqual([]);
    });

    it("names the position of a bad field value", async () => {
      const s = await setup();
      const result = await importContactsAs(db, s.key, {
        contacts: [{ email: email("x"), attributes: { plan: "" } }],
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_attributes", field: "contacts.0.attributes.plan" },
      });
    });

    it("ties the approval of a big import to the details, not only to the addresses", async () => {
      const s = await setup();
      const addresses = Array.from(
        { length: IMPORT_APPROVAL_THRESHOLD + 1 },
        (_, i) => `big${i}-${run}-${counter}@example.org`,
      );
      const withName = (name: string) =>
        addresses.map((address, i) =>
          i === 0 ? { email: address, firstName: name } : { email: address },
        );
      const asked = await importContactsAs(db, s.key, { contacts: withName("Ada") });
      expect(asked).toMatchObject({ ok: true, outcome: "approval_pending" });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      const decided = await decideApprovalAs(db, person(s.accountId), {
        approvalId: asked.approvalId,
        decision: "approve",
      });
      expect(decided.ok).toBe(true);
      // The same addresses with another name are another import: it asks again.
      const other = await importContactsAs(db, s.key, { contacts: withName("Grace") });
      expect(other).toMatchObject({ ok: true, outcome: "approval_pending" });
      if (other.ok && other.outcome === "approval_pending") {
        expect(other.approvalId).not.toBe(asked.approvalId);
      }
      expect(await db.select().from(contacts).where(eq(contacts.accountId, s.accountId))).toEqual(
        [],
      );
      // The approved one runs, once, with its own name.
      const done = await importContactsAs(db, s.key, { contacts: withName("Ada") });
      expect(done).toMatchObject({
        ok: true,
        outcome: "imported",
        created: IMPORT_APPROVAL_THRESHOLD + 1,
      });
      const [first] = await db
        .select()
        .from(contacts)
        .where(eq(contacts.email, addresses[0] ?? ""));
      expect(first?.firstName).toBe("Ada");
    });

    it("does not change the fingerprint when only the order of the rows changes", async () => {
      const s = await setup();
      const addresses = Array.from(
        { length: IMPORT_APPROVAL_THRESHOLD + 1 },
        (_, i) => `ord${i}-${run}-${counter}@example.org`,
      );
      const rows = addresses.map((address) => ({ email: address, firstName: "Ada" }));
      const asked = await importContactsAs(db, s.key, { contacts: rows });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      const again = await importContactsAs(db, s.key, { contacts: [...rows].reverse() });
      expect(again).toMatchObject({ ok: true, outcome: "approval_pending" });
      if (again.ok && again.outcome === "approval_pending") {
        expect(again.approvalId).toBe(asked.approvalId);
      }
    });
  });

  describe("delete", () => {
    it("takes the details with the contact", async () => {
      const s = await setup();
      const contact = await add(s, { firstName: "Ada" });
      const asked = await deleteContactAs(db, s.key, { contactId: contact.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await decideApprovalAs(db, person(s.accountId), {
        approvalId: asked.approvalId,
        decision: "approve",
      });
      const done = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(done).toMatchObject({ ok: true, outcome: "deleted" });
      expect(await db.select().from(contacts).where(eq(contacts.id, contact.id))).toEqual([]);
    });
  });

  describe("the database", () => {
    it("refuses a name that is too long, and fields that are not an object", async () => {
      const s = await setup();
      const contact = await add(s);
      await expect(
        db
          .update(contacts)
          .set({ firstName: "a".repeat(101) })
          .where(eq(contacts.id, contact.id)),
      ).rejects.toThrow();
      await expect(
        db
          .update(contacts)
          .set({ attributes: [] as unknown as Record<string, string> })
          .where(eq(contacts.id, contact.id)),
      ).rejects.toThrow();
    });
  });
});
