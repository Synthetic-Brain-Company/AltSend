import { accounts, activityLogEntries, contacts, createDb, type Db, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { getContactAs, listContactsAs } from "./read-contacts.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("reading contacts", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Contacts ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["contacts:read"],
  ): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  // Adds one contact. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addContact(
    accountId: string,
    options: {
      at?: string;
      status?: "never_subscribed" | "subscribed" | "unsubscribed";
    } = {},
  ) {
    const email = `contact${++counter}@example.org`;
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId,
        email,
        subscriptionStatus: options.status ?? "never_subscribed",
      })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update contacts set created_at = ${options.at}::timestamptz where id = ${contact.id}`,
      );
    }
    return { id: contact.id, email };
  }

  async function readAll(accountId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listContactsAs(db, caller(accountId), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.contacts.map((contact) => contact.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("listContactsAs", () => {
    it("gives an empty page and no cursor for an account with no contact", async () => {
      const account = await makeAccount();
      expect(await listContactsAs(db, caller(account), {})).toEqual({
        ok: true,
        contacts: [],
        nextCursor: null,
      });
    });

    it("gives each contact with its address, status and time, and nothing else", async () => {
      const account = await makeAccount();
      const contact = await addContact(account, { status: "subscribed" });
      expect(await listContactsAs(db, caller(account), {})).toEqual({
        ok: true,
        contacts: [
          {
            id: contact.id,
            email: contact.email,
            subscriptionStatus: "subscribed",
            firstName: null,
            lastName: null,
            attributes: {},
            createdAt: expect.any(Date),
          },
        ],
        nextCursor: null,
      });
    });

    it("gives the newest contact first", async () => {
      const account = await makeAccount();
      const old = await addContact(account, { at: "2026-12-20T09:00:00.000000Z" });
      const newest = await addContact(account, { at: "2026-12-22T09:00:00.000000Z" });
      const middle = await addContact(account, { at: "2026-12-21T09:00:00.000000Z" });
      const result = await listContactsAs(db, caller(account), {});
      expect(result.ok && result.contacts.map((contact) => contact.id)).toEqual([
        newest.id,
        middle.id,
        old.id,
      ]);
    });

    it("walks every contact once, in order, across pages of different sizes", async () => {
      const account = await makeAccount();
      const made: string[] = [];
      for (let day = 1; day <= 7; day++) {
        made.push((await addContact(account, { at: `2026-12-0${day}T09:00:00.000000Z` })).id);
      }
      for (const limit of [1, 2, 3, 7, 8, 100]) {
        expect(await readAll(account, limit)).toEqual([...made].reverse());
      }
    });

    it("does not skip or repeat contacts made inside the same millisecond", async () => {
      const account = await makeAccount();
      const a = await addContact(account, { at: "2026-12-22T09:00:00.123100Z" });
      const b = await addContact(account, { at: "2026-12-22T09:00:00.123456Z" });
      const c = await addContact(account, { at: "2026-12-22T09:00:00.123999Z" });
      const before = await addContact(account, { at: "2026-12-22T09:00:00.122999Z" });
      expect(await readAll(account, 1)).toEqual([c.id, b.id, a.id, before.id]);
    });

    it("does not skip or repeat contacts made at the very same moment, and breaks the tie by ID", async () => {
      const account = await makeAccount();
      // The IDs are chosen, and made in a different order than their sort order, so the order that
      // Postgres stores the rows in is not the order that we must give them in.
      const suffixes = ["c", "a", "e", "b", "d"];
      for (const suffix of suffixes) {
        await db.insert(contacts).values({
          id: `ctc_${"A".repeat(23)}${suffix}`,
          accountId: account,
          email: `tie${++counter}@example.org`,
        });
        await db.execute(
          sql`update contacts set created_at = '2026-12-22T09:00:00.500000Z'::timestamptz where id = ${`ctc_${"A".repeat(23)}${suffix}`}`,
        );
      }
      const expected = ["e", "d", "c", "b", "a"].map((suffix) => `ctc_${"A".repeat(23)}${suffix}`);
      expect(await readAll(account, 2)).toEqual(expected);
      expect(await readAll(account, 1)).toEqual(expected);

      // The index already gives ties in ID order, so the explicit sort by ID shows only when
      // Postgres does not use the index. This reads again with the index switched off, inside one
      // transaction, so the check does not depend on the plan that Postgres picks.
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local enable_indexscan = off`);
        await tx.execute(sql`set local enable_bitmapscan = off`);
        await tx.execute(sql`set local enable_indexonlyscan = off`);
        const ids: string[] = [];
        let cursor: string | undefined;
        for (let pages = 0; pages < 10; pages++) {
          const result = await listContactsAs(tx as unknown as Db, caller(account), {
            limit: 2,
            ...(cursor === undefined ? {} : { cursor }),
          });
          if (!result.ok) throw new Error("The page failed.");
          ids.push(...result.contacts.map((contact) => contact.id));
          if (result.nextCursor === null) break;
          cursor = result.nextCursor;
        }
        expect(ids).toEqual(expected);
      });
    });

    it("says there is a next page only when there is one", async () => {
      const account = await makeAccount();
      await addContact(account);
      await addContact(account);
      const exact = await listContactsAs(db, caller(account), { limit: 2 });
      const short = await listContactsAs(db, caller(account), { limit: 1 });
      expect(exact.ok && exact.nextCursor).toBeNull();
      expect(short.ok && typeof short.nextCursor).toBe("string");
    });

    it("gives a page of the default size when the limit is not given", async () => {
      const account = await makeAccount();
      for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addContact(account);
      const result = await listContactsAs(db, caller(account), {});
      expect(result.ok && result.contacts).toHaveLength(DEFAULT_PAGE_SIZE);
      expect(result.ok && result.nextCursor).not.toBeNull();
    });

    it("filters by subscription status, and the filter works with the cursor", async () => {
      const account = await makeAccount();
      const s1 = await addContact(account, {
        status: "subscribed",
        at: "2026-12-20T09:00:00.000000Z",
      });
      await addContact(account, { status: "unsubscribed", at: "2026-12-21T09:00:00.000000Z" });
      const s2 = await addContact(account, {
        status: "subscribed",
        at: "2026-12-22T09:00:00.000000Z",
      });
      const never = await addContact(account, { at: "2026-12-23T09:00:00.000000Z" });
      expect(await readAll(account, 1, { subscriptionStatus: "subscribed" })).toEqual([
        s2.id,
        s1.id,
      ]);
      expect(await readAll(account, 5, { subscriptionStatus: "never_subscribed" })).toEqual([
        never.id,
      ]);
      expect(await readAll(account, 5, { subscriptionStatus: "unsubscribed" })).toHaveLength(1);
    });

    it("never gives a contact of another account, and a cursor does not reach into one", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const own = await addContact(mine, { at: "2026-12-21T09:00:00.000000Z" });
      const other = await addContact(theirs, { at: "2026-12-22T09:00:00.000000Z" });
      expect(await readAll(mine, 10)).toEqual([own.id]);
      const result = await listContactsAs(db, caller(mine), {
        cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other.id),
      });
      expect(result.ok && result.contacts.map((contact) => contact.id)).toEqual([own.id]);
    });

    it("refuses a key without the contacts:read scope, and reads nothing", async () => {
      const account = await makeAccount();
      await addContact(account);
      expect(
        await listContactsAs(db, caller(account, ["emails:read", "contacts:write"]), {}),
      ).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
        },
      });
    });

    it("checks the scope before the limit and the cursor", async () => {
      const account = await makeAccount();
      const result = await listContactsAs(db, caller(account, []), { limit: 0, cursor: "x" });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
      "refuses the limit %s with invalid_limit",
      async (limit) => {
        const account = await makeAccount();
        expect(await listContactsAs(db, caller(account), { limit })).toMatchObject({
          ok: false,
          error: { code: "invalid_limit", field: "limit" },
        });
      },
    );

    it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
      const account = await makeAccount();
      expect(await listContactsAs(db, caller(account), { cursor })).toMatchObject({
        ok: false,
        error: { code: "invalid_cursor", field: "cursor" },
      });
    });

    it("refuses a cursor made for the email list", async () => {
      const account = await makeAccount();
      const result = await listContactsAs(db, caller(account), {
        cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "msg_abcdefghijklmnopqrstuvwx"),
      });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
    });

    it("writes nothing to the activity log", async () => {
      const account = await makeAccount();
      await addContact(account);
      await listContactsAs(db, caller(account), {});
      expect(
        await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
      ).toEqual([]);
    });
  });

  describe("getContactAs", () => {
    it("gives one contact", async () => {
      const account = await makeAccount();
      const contact = await addContact(account, { status: "unsubscribed" });
      expect(await getContactAs(db, caller(account), { contactId: contact.id })).toEqual({
        ok: true,
        contact: {
          id: contact.id,
          email: contact.email,
          subscriptionStatus: "unsubscribed",
          firstName: null,
          lastName: null,
          attributes: {},
          createdAt: expect.any(Date),
        },
      });
    });

    it("gives contact_not_found for an ID that does not exist", async () => {
      const account = await makeAccount();
      expect(
        await getContactAs(db, caller(account), { contactId: "ctc_doesnotexist000000000000" }),
      ).toEqual({
        ok: false,
        error: {
          code: "contact_not_found",
          message: "No contact with this ID. Check the ID and try again.",
          field: "id",
        },
      });
    });

    it("gives the same answer for a contact of another account", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const other = await addContact(theirs);
      const real = await getContactAs(db, caller(mine), { contactId: other.id });
      const missing = await getContactAs(db, caller(mine), {
        contactId: "ctc_doesnotexist000000000000",
      });
      expect(real).toEqual(missing);
      expect(JSON.stringify(real)).not.toContain(other.email);
    });

    it("refuses a key without the contacts:read scope", async () => {
      const account = await makeAccount();
      const contact = await addContact(account);
      expect(
        await getContactAs(db, caller(account, ["contacts:write"]), { contactId: contact.id }),
      ).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("writes nothing to the activity log", async () => {
      const account = await makeAccount();
      const contact = await addContact(account);
      await getContactAs(db, caller(account), { contactId: contact.id });
      expect(
        await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
      ).toEqual([]);
    });
  });
});
