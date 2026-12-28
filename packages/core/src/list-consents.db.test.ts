import {
  accounts,
  activityLogEntries,
  consents,
  contacts,
  createDb,
  type Db,
  eq,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { listConsentsAs } from "./list-consents.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read contacts. Use a key with the contacts:read scope.";
const NOT_FOUND = {
  code: "contact_not_found",
  message: "No contact with this ID. Check the ID and try again.",
  field: "id",
};

describe("listConsentsAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Consents ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function makeContact(accountId: string) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `person-${tag}-${++counter}@example.com` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    return contact.id;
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

  // Adds one consent record. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addConsent(
    accountId: string,
    contactId: string,
    options: {
      at?: string;
      id?: string;
      source?: "api" | "form" | "import" | "dashboard";
      note?: string | null;
    } = {},
  ) {
    const [row] = await db
      .insert(consents)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId,
        contactId,
        source: options.source ?? "api",
        note: options.note === undefined ? null : options.note,
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update consents set created_at = ${options.at}::timestamptz where id = ${row.id}`,
      );
    }
    return row.id;
  }

  async function readAll(accountId: string, contactId: string, limit: number) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listConsentsAs(db, caller(accountId), {
        contactId,
        limit,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.consents.map((consent) => consent.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for a contact with no consent record", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    expect(await listConsentsAs(db, caller(account), { contactId: contact })).toEqual({
      ok: true,
      consents: [],
      nextCursor: null,
    });
  });

  it("gives each record with its source, note and time, and nothing else", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const withNote = await addConsent(account, contact, {
      source: "form",
      note: "Ticked the box on the pricing page",
      at: "2026-12-21T09:00:00.000000Z",
    });
    const noNote = await addConsent(account, contact, {
      source: "import",
      at: "2026-12-22T09:00:00.000000Z",
    });
    expect(await listConsentsAs(db, caller(account), { contactId: contact })).toEqual({
      ok: true,
      consents: [
        {
          id: noNote,
          source: "import",
          note: null,
          createdAt: new Date("2026-12-22T09:00:00.000Z"),
        },
        {
          id: withNote,
          source: "form",
          note: "Ticked the box on the pricing page",
          createdAt: new Date("2026-12-21T09:00:00.000Z"),
        },
      ],
      nextCursor: null,
    });
  });

  it("gives the newest record first", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const old = await addConsent(account, contact, { at: "2026-12-20T09:00:00.000000Z" });
    const newer = await addConsent(account, contact, { at: "2026-12-22T09:00:00.000000Z" });
    const middle = await addConsent(account, contact, { at: "2026-12-21T09:00:00.000000Z" });
    const result = await listConsentsAs(db, caller(account), { contactId: contact });
    expect(result.ok && result.consents.map((consent) => consent.id)).toEqual([newer, middle, old]);
  });

  it("walks every record once, in order, across pages of different sizes", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const made: string[] = [];
    for (let day = 1; day <= 7; day++) {
      made.push(await addConsent(account, contact, { at: `2026-12-0${day}T09:00:00.000000Z` }));
    }
    for (const limit of [1, 2, 3, 7, 8, 100]) {
      expect(await readAll(account, contact, limit)).toEqual([...made].reverse());
    }
  });

  it("does not skip or repeat records inside the same millisecond", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const a = await addConsent(account, contact, { at: "2026-12-22T09:00:00.123100Z" });
    const b = await addConsent(account, contact, { at: "2026-12-22T09:00:00.123456Z" });
    const c = await addConsent(account, contact, { at: "2026-12-22T09:00:00.123999Z" });
    expect(await readAll(account, contact, 1)).toEqual([c, b, a]);
  });

  it("does not skip or repeat records at the very same moment, and breaks the tie by ID", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    // The IDs are chosen, and made in a different order than their sort order, so the order that
    // Postgres stores the rows in is not the order that we must give them in.
    const idOf = (suffix: string) => `cns_${"A".repeat(23)}${suffix}`;
    for (const suffix of ["c", "a", "e", "b", "d"]) {
      await addConsent(account, contact, { id: idOf(suffix), at: "2026-12-22T09:00:00.500000Z" });
    }
    const expected = ["e", "d", "c", "b", "a"].map(idOf);
    expect(await readAll(account, contact, 2)).toEqual(expected);
    expect(await readAll(account, contact, 1)).toEqual(expected);

    // Read again with the indexes switched off, inside one transaction, so the check does not
    // depend on the plan that Postgres picks.
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_indexscan = off`);
      await tx.execute(sql`set local enable_bitmapscan = off`);
      await tx.execute(sql`set local enable_indexonlyscan = off`);
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const result = await listConsentsAs(tx as unknown as Db, caller(account), {
          contactId: contact,
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.consents.map((consent) => consent.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(ids).toEqual(expected);
    });
  });

  it("says there is a next page only when there is one", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    await addConsent(account, contact);
    await addConsent(account, contact);
    const exact = await listConsentsAs(db, caller(account), { contactId: contact, limit: 2 });
    const short = await listConsentsAs(db, caller(account), { contactId: contact, limit: 1 });
    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addConsent(account, contact);
    const result = await listConsentsAs(db, caller(account), { contactId: contact });
    expect(result.ok && result.consents).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("gives only the records of the contact that was asked for", async () => {
    const account = await makeAccount();
    const mine = await makeContact(account);
    const other = await makeContact(account);
    const own = await addConsent(account, mine, { at: "2026-12-21T09:00:00.000000Z" });
    const stranger = await addConsent(account, other, {
      at: "2026-12-22T09:00:00.000000Z",
      note: "Belongs to the other contact",
    });
    expect(await readAll(account, mine, 10)).toEqual([own]);
    expect(await readAll(account, other, 10)).toEqual([stranger]);
    const result = await listConsentsAs(db, caller(account), {
      contactId: mine,
      cursor: encodeCursor("2026-12-23T09:00:00.000000Z", stranger),
    });
    expect(result.ok && result.consents.map((consent) => consent.id)).toEqual([own]);
    expect(JSON.stringify(result)).not.toContain("Belongs to the other contact");
  });

  it("answers contact_not_found for a contact of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirContact = await makeContact(theirs);
    await addConsent(theirs, theirContact, { note: "Secret note" });
    const foreign = await listConsentsAs(db, caller(mine), { contactId: theirContact });
    const missing = await listConsentsAs(db, caller(mine), {
      contactId: `ctc_${"A".repeat(24)}`,
    });
    expect(foreign).toEqual({ ok: false, error: NOT_FOUND });
    expect(missing).toEqual(foreign);
    expect(JSON.stringify(foreign)).not.toContain("Secret note");
  });

  it("answers contact_not_found, not an empty page, for an unknown contact", async () => {
    const account = await makeAccount();
    const result = await listConsentsAs(db, caller(account), { contactId: "ctc_missing" });
    expect(result).toEqual({ ok: false, error: NOT_FOUND });
  });

  it("refuses a key without the contacts:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    await addConsent(account, contact);
    for (const scopes of [
      ["emails:read"],
      ["domains:read"],
      ["contacts:write"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await listConsentsAs(db, caller(account, scopes), { contactId: contact })).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before the limit, the cursor and the contact", async () => {
    const account = await makeAccount();
    const result = await listConsentsAs(db, caller(account, []), {
      contactId: "ctc_missing",
      limit: 0,
      cursor: "x",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it("checks the limit and the cursor before it looks for the contact", async () => {
    const account = await makeAccount();
    const result = await listConsentsAs(db, caller(account), {
      contactId: "ctc_missing",
      limit: 0,
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_limit" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const account = await makeAccount();
      const contact = await makeContact(account);
      expect(
        await listConsentsAs(db, caller(account), { contactId: contact, limit }),
      ).toMatchObject({
        ok: false,
        error: { code: "invalid_limit", field: "limit" },
      });
    },
  );

  it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    expect(await listConsentsAs(db, caller(account), { contactId: contact, cursor })).toMatchObject(
      {
        ok: false,
        error: { code: "invalid_cursor", field: "cursor" },
      },
    );
  });

  it("refuses a cursor made for another list", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const result = await listConsentsAs(db, caller(account), {
      contactId: contact,
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "ctc_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    await addConsent(account, contact);
    await listConsentsAs(db, caller(account), { contactId: contact });
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
