import { accounts, activityLogEntries, consents, contacts, createDb, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listConsentsAs } from "./list-consents.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Source = "api" | "form" | "import" | "dashboard";

describe("listConsentsAs by source", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  // The tag keeps these addresses apart from the ones other test files make in the same database.
  const tag = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Consents Source ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function makeContact(accountId: string) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `csource-${tag}-${++counter}@example.com` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    return contact.id;
  }

  const caller = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["contacts:read"],
  });

  // Adds one consent record. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addEntry(
    accountId: string,
    contactId: string,
    at: string,
    source: Source = "api",
  ) {
    const [row] = await db
      .insert(consents)
      .values({ accountId, contactId, source, note: null })
      .returning();
    if (!row) throw new Error("Setup failed.");
    await db.execute(sql`update consents set created_at = ${at}::timestamptz where id = ${row.id}`);
    return row.id;
  }

  // Reads every page until the end, with the page size given, and gives the IDs in order.
  async function readAll(accountId: string, contactId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listConsentsAs(db, caller(accountId), {
        contactId,
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.consents.map((entry) => entry.id));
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

  const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);

  it("gives only the records with that source, newest first", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const form1 = await addEntry(account, contact, "2026-12-20T09:00:00.000000Z", "form");
    await addEntry(account, contact, "2026-12-21T09:00:00.000000Z", "api");
    const form2 = await addEntry(account, contact, "2026-12-22T09:00:00.000000Z", "form");
    await addEntry(account, contact, "2026-12-23T09:00:00.000000Z", "import");
    await addEntry(account, contact, "2026-12-24T09:00:00.000000Z", "dashboard");
    expect(await readAll(account, contact, 10, { source: "form" })).toEqual([form2, form1]);
    expect(await readAll(account, contact, 10, { source: "api" })).toHaveLength(1);
    expect(await readAll(account, contact, 10, { source: "import" })).toHaveLength(1);
    expect(await readAll(account, contact, 10, { source: "dashboard" })).toHaveLength(1);
  });

  it("gives the same list in the same order across pages", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const ids: string[] = [];
    for (let day = 10; day <= 15; day++) {
      ids.push(await addEntry(account, contact, `2026-12-${day}T09:00:00.000000Z`, "form"));
      await addEntry(account, contact, `2026-12-${day}T10:00:00.000000Z`, "api");
    }
    const expected = [...ids].reverse();
    expect(await readAll(account, contact, 1, { source: "form" })).toEqual(expected);
    expect(await readAll(account, contact, 4, { source: "form" })).toEqual(expected);
  });

  it("works with the time range", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    await addEntry(account, contact, "2026-12-19T09:00:00.000000Z", "form");
    const wanted = await addEntry(account, contact, "2026-12-21T09:00:00.000000Z", "form");
    await addEntry(account, contact, "2026-12-21T10:00:00.000000Z", "api");
    await addEntry(account, contact, "2026-12-25T09:00:00.000000Z", "form");
    expect(
      await readAll(account, contact, 10, { source: "form", since: t(20), until: t(23) }),
    ).toEqual([wanted]);
  });

  it("gives an empty page for a source that no record has", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    await addEntry(account, contact, "2026-12-20T09:00:00.000000Z", "form");
    expect(await readAll(account, contact, 10, { source: "import" })).toEqual([]);
  });

  it("never gives a record of another contact", async () => {
    const account = await makeAccount();
    const mine = await makeContact(account);
    const other = await makeContact(account);
    const own = await addEntry(account, mine, "2026-12-21T09:00:00.000000Z", "form");
    await addEntry(account, other, "2026-12-21T09:30:00.000000Z", "form");
    expect(await readAll(account, mine, 10, { source: "form" })).toEqual([own]);
  });

  it("never gives a record of another account, and answers contact_not_found for its contact", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const myContact = await makeContact(mine);
    const theirContact = await makeContact(theirs);
    const own = await addEntry(mine, myContact, "2026-12-21T09:00:00.000000Z", "form");
    await addEntry(theirs, theirContact, "2026-12-21T09:30:00.000000Z", "form");
    expect(await readAll(mine, myContact, 10, { source: "form" })).toEqual([own]);
    const result = await listConsentsAs(db, caller(mine), {
      contactId: theirContact,
      source: "form",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "contact_not_found" } });
  });

  it("gives all records when no source is sent", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const one = await addEntry(account, contact, "2026-01-01T09:00:00.000000Z", "form");
    const two = await addEntry(account, contact, "2026-12-31T09:00:00.000000Z", "api");
    expect(await readAll(account, contact, 10)).toEqual([two, one]);
  });
});
