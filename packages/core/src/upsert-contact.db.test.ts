import {
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  consents,
  contacts,
  createDb,
  eq,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { createApiKey, type KeyCaller } from "./api-keys.js";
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
const BOTH: KeyCaller["scopes"] = ["contacts:write", "contacts:subscribe"];

describe("upsertContactAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Upsert ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }
  const caller = (accountId: string, scopes: KeyCaller["scopes"] = WRITE): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });
  const address = () => `person${++counter}@example.org`;
  const contactsOf = (accountId: string) =>
    db.select().from(contacts).where(eq(contacts.accountId, accountId));
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const consentsOf = (accountId: string) =>
    db.select().from(consents).where(eq(consents.accountId, accountId));

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("adding a contact", () => {
    it("makes a contact who is never subscribed, and says it was created", async () => {
      const accountId = await makeAccount();
      const email = address();
      const result = await upsertContactAs(db, caller(accountId), { email });
      expect(result).toMatchObject({
        ok: true,
        created: true,
        contact: { email, subscriptionStatus: "never_subscribed" },
      });
      expect(await contactsOf(accountId)).toHaveLength(1);
      expect(await consentsOf(accountId)).toEqual([]);
    });

    it("stores the address trimmed and in lower case", async () => {
      const accountId = await makeAccount();
      const result = await upsertContactAs(db, caller(accountId), {
        email: "  Mixed.Case@Example.ORG ",
      });
      expect(result).toMatchObject({ ok: true, contact: { email: "mixed.case@example.org" } });
    });

    it("finds the contact the second time, and says it was not created", async () => {
      const accountId = await makeAccount();
      const email = address();
      const first = await upsertContactAs(db, caller(accountId), { email });
      const second = await upsertContactAs(db, caller(accountId), { email: email.toUpperCase() });
      expect(first.ok && first.created).toBe(true);
      expect(second).toMatchObject({ ok: true, created: false });
      expect(second.ok && second.contact.id).toBe(first.ok && first.contact.id);
      expect(await contactsOf(accountId)).toHaveLength(1);
    });

    it("makes one contact and one created answer when five calls come at once", async () => {
      const accountId = await makeAccount();
      const email = address();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => upsertContactAs(db, caller(accountId), { email })),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(results.filter((r) => r.ok && r.created)).toHaveLength(1);
      expect(await contactsOf(accountId)).toHaveLength(1);
      expect(
        (await logOf(accountId)).filter((entry) => entry.action === "contact.created"),
      ).toHaveLength(1);
    });

    it("writes one log entry by the key, with IDs only and no address", async () => {
      const accountId = await makeAccount();
      const email = address();
      const result = await upsertContactAs(db, caller(accountId), { email });
      const log = await logOf(accountId);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        action: "contact.created",
        actorType: "key",
        actorId: "key_example",
        targetType: "contact",
        targetId: result.ok ? result.contact.id : "",
      });
      expect(JSON.stringify(log)).not.toContain(email);
    });

    it("writes no log entry when the contact was already there", async () => {
      const accountId = await makeAccount();
      const email = address();
      await upsertContactAs(db, caller(accountId), { email });
      await upsertContactAs(db, caller(accountId), { email });
      expect(await logOf(accountId)).toHaveLength(1);
    });

    it("keeps the same address apart in two accounts", async () => {
      const one = await makeAccount();
      const two = await makeAccount();
      const email = address();
      const first = await upsertContactAs(db, caller(one), { email });
      const second = await upsertContactAs(db, caller(two), { email });
      expect(first.ok && first.created).toBe(true);
      expect(second.ok && second.created).toBe(true);
      expect(first.ok && first.contact.id).not.toBe(second.ok && second.contact.id);
    });

    it("does not change the status of a contact that is already subscribed or unsubscribed", async () => {
      const accountId = await makeAccount();
      const subscribed = address();
      const gone = address();
      await upsertContactAs(db, caller(accountId, BOTH), {
        email: subscribed,
        subscribe: true,
        consentNote: "Ticked the box on the sign-up page",
      });
      await upsertContactAs(db, caller(accountId), { email: gone });
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email: gone,
        reason: "unsubscribe",
      });
      const one = await upsertContactAs(db, caller(accountId), { email: subscribed });
      const two = await upsertContactAs(db, caller(accountId), { email: gone });
      expect(one).toMatchObject({ ok: true, contact: { subscriptionStatus: "subscribed" } });
      expect(two).toMatchObject({ ok: true, contact: { subscriptionStatus: "unsubscribed" } });
    });

    it("can add a contact whose address is suppressed, as a plain contact", async () => {
      const accountId = await makeAccount();
      const email = address();
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email,
        reason: "bounce",
      });
      const result = await upsertContactAs(db, caller(accountId), { email });
      expect(result).toMatchObject({
        ok: true,
        created: true,
        contact: { subscriptionStatus: "never_subscribed" },
      });
    });
  });

  describe("the checks that come first", () => {
    it("refuses a key without contacts:write, and changes nothing", async () => {
      const accountId = await makeAccount();
      const result = await upsertContactAs(db, caller(accountId, ["emails:send"]), {
        email: address(),
      });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot write contacts. Use a key with the contacts:write scope.",
        },
      });
      expect(await contactsOf(accountId)).toEqual([]);
      expect(await logOf(accountId)).toEqual([]);
    });

    it("refuses a key with only contacts:subscribe, because writing comes first", async () => {
      const accountId = await makeAccount();
      const result = await upsertContactAs(db, caller(accountId, ["contacts:subscribe"]), {
        email: address(),
        subscribe: true,
        consentNote: "Ticked the box",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(await contactsOf(accountId)).toEqual([]);
    });

    it("refuses an address that is not valid, and makes nothing", async () => {
      const accountId = await makeAccount();
      for (const email of ["", "   ", "not-an-address", "a@b", `${"a".repeat(250)}@example.org`]) {
        const result = await upsertContactAs(db, caller(accountId), { email });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_email", field: "email" },
        });
      }
      expect(await contactsOf(accountId)).toEqual([]);
    });
  });

  describe("subscribe: true", () => {
    const note = "Ticked the box on the sign-up page";

    it("records the opt-in with the source api, by the key, and subscribes the contact", async () => {
      const accountId = await makeAccount();
      const email = address();
      const result = await upsertContactAs(db, caller(accountId, BOTH), {
        email,
        subscribe: true,
        consentNote: `  ${note}  `,
      });
      expect(result).toMatchObject({
        ok: true,
        created: true,
        contact: { email, subscriptionStatus: "subscribed" },
      });
      const rows = await consentsOf(accountId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ source: "api", note });
      const log = await logOf(accountId);
      expect(log.map((entry) => entry.action).sort()).toEqual([
        "contact.created",
        "contact.subscribed",
      ]);
      expect(
        log.every((entry) => entry.actorType === "key" && entry.actorId === "key_example"),
      ).toBe(true);
      expect(JSON.stringify(log)).not.toContain(email);
    });

    it("subscribes a contact that already exists, and says it was not created", async () => {
      const accountId = await makeAccount();
      const email = address();
      await upsertContactAs(db, caller(accountId), { email });
      const result = await upsertContactAs(db, caller(accountId, BOTH), {
        email,
        subscribe: true,
        consentNote: note,
      });
      expect(result).toMatchObject({
        ok: true,
        created: false,
        contact: { subscriptionStatus: "subscribed" },
      });
    });

    it("saves one consent row when the same call is repeated, or comes five times at once", async () => {
      const accountId = await makeAccount();
      const email = address();
      const call = () =>
        upsertContactAs(db, caller(accountId, BOTH), {
          email,
          subscribe: true,
          consentNote: note,
        });
      await call();
      await Promise.all(Array.from({ length: 5 }, call));
      expect(await consentsOf(accountId)).toHaveLength(1);
    });

    it("refuses a key without contacts:subscribe, and makes no contact", async () => {
      const accountId = await makeAccount();
      const result = await upsertContactAs(db, caller(accountId, WRITE), {
        email: address(),
        subscribe: true,
        consentNote: note,
      });
      expect(result).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message:
            "This API key cannot record consent. Use a key with the contacts:subscribe scope.",
        },
      });
      expect(await contactsOf(accountId)).toEqual([]);
      expect(await consentsOf(accountId)).toEqual([]);
    });

    it.each([undefined, "", "   "])(
      "needs a note: %j is refused, and makes no contact",
      async (consentNote) => {
        const accountId = await makeAccount();
        const result = await upsertContactAs(db, caller(accountId, BOTH), {
          email: address(),
          subscribe: true,
          ...(consentNote === undefined ? {} : { consentNote }),
        });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_note", field: "consentNote" },
        });
        expect(await contactsOf(accountId)).toEqual([]);
      },
    );

    it("accepts a note of 500 characters and refuses one of 501", async () => {
      const accountId = await makeAccount();
      const ok = await upsertContactAs(db, caller(accountId, BOTH), {
        email: address(),
        subscribe: true,
        consentNote: "a".repeat(500),
      });
      const tooLong = await upsertContactAs(db, caller(accountId, BOTH), {
        email: address(),
        subscribe: true,
        consentNote: "a".repeat(501),
      });
      expect(ok.ok).toBe(true);
      expect(tooLong).toMatchObject({
        ok: false,
        error: { code: "invalid_note", field: "consentNote" },
      });
      expect(await contactsOf(accountId)).toHaveLength(1);
    });

    it("refuses a suppressed address, and does not subscribe it", async () => {
      const accountId = await makeAccount();
      const email = address();
      await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email,
        reason: "unsubscribe",
      });
      const result = await upsertContactAs(db, caller(accountId, BOTH), {
        email,
        subscribe: true,
        consentNote: note,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "recipient_suppressed", field: "email" },
      });
      expect(await consentsOf(accountId)).toEqual([]);
      const [contact] = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.accountId, accountId), eq(contacts.email, email)));
      expect(contact?.subscriptionStatus).not.toBe("subscribed");
    });
  });

  describe("subscribe: false and a note", () => {
    it("leaves the status alone and never unsubscribes", async () => {
      const accountId = await makeAccount();
      const email = address();
      await upsertContactAs(db, caller(accountId, BOTH), {
        email,
        subscribe: true,
        consentNote: "Ticked the box",
      });
      const result = await upsertContactAs(db, caller(accountId, BOTH), {
        email,
        subscribe: false,
      });
      expect(result).toMatchObject({ ok: true, contact: { subscriptionStatus: "subscribed" } });
    });

    it("does not need contacts:subscribe when subscribe is false", async () => {
      const accountId = await makeAccount();
      const result = await upsertContactAs(db, caller(accountId, WRITE), {
        email: address(),
        subscribe: false,
      });
      expect(result.ok).toBe(true);
    });

    it("refuses a note without subscribe: true, so a note never hangs loose", async () => {
      const accountId = await makeAccount();
      for (const input of [
        { consentNote: "Ticked the box" },
        { subscribe: false, consentNote: "x" },
        { consentNote: "" },
        { subscribe: false, consentNote: "   " },
      ]) {
        const result = await upsertContactAs(db, caller(accountId, BOTH), {
          email: address(),
          ...input,
        });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_note", field: "consentNote" },
        });
      }
      expect(await contactsOf(accountId)).toEqual([]);
    });
  });

  it("can be given to a new key", async () => {
    const accountId = await makeAccount();
    const created = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example contacts key",
      scopes: ["contacts:write", "contacts:subscribe"],
    });
    expect(created.ok && created.key.scopes).toEqual(["contacts:write", "contacts:subscribe"]);
  });
});
