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

describe("listConsentsAs with a time range", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  // The tag keeps these addresses apart from the ones other test files make in the same database.
  const tag = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Consents Time ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function makeContact(accountId: string) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `ctime-${tag}-${++counter}@example.com` })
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
  async function addEntry(accountId: string, contactId: string, at: string) {
    const [row] = await db
      .insert(consents)
      .values({ accountId, contactId, source: "api", note: null })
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

  it("filters by time: since is included and until is not", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const d20 = await addEntry(account, contact, "2026-12-20T09:00:00.000000Z");
    const d21 = await addEntry(account, contact, "2026-12-21T09:00:00.000000Z");
    const d22 = await addEntry(account, contact, "2026-12-22T09:00:00.000000Z");
    expect(await readAll(account, contact, 10, { since: t(21) })).toEqual([d22, d21]);
    expect(await readAll(account, contact, 10, { until: t(22) })).toEqual([d21, d20]);
    expect(await readAll(account, contact, 10, { since: t(21), until: t(22) })).toEqual([d21]);
    expect(await readAll(account, contact, 10, { since: t(22), until: t(21) })).toEqual([]);
    expect(await readAll(account, contact, 1, { since: t(20), until: t(23) })).toEqual([
      d22,
      d21,
      d20,
    ]);
  });

  it("gives the whole window across pages, newest first", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const ids: string[] = [];
    for (let day = 10; day <= 17; day++) {
      ids.push(await addEntry(account, contact, `2026-12-${day}T09:00:00.000000Z`));
    }
    // since day 12, until day 16: days 12, 13, 14, 15, newest first.
    const expected = [ids[5], ids[4], ids[3], ids[2]];
    expect(await readAll(account, contact, 1, { since: t(12), until: t(16) })).toEqual(expected);
    expect(await readAll(account, contact, 3, { since: t(12), until: t(16) })).toEqual(expected);
  });

  it("puts a record one microsecond before or after the edge on the right side", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const justBefore = await addEntry(account, contact, "2026-12-22T08:59:59.999999Z");
    const justAfter = await addEntry(account, contact, "2026-12-22T09:00:00.000001Z");
    expect(await readAll(account, contact, 10, { until: t(22) })).toEqual([justBefore]);
    expect(await readAll(account, contact, 10, { since: t(22) })).toEqual([justAfter]);
  });

  it("never gives a record of another contact inside the window", async () => {
    const account = await makeAccount();
    const mine = await makeContact(account);
    const other = await makeContact(account);
    const own = await addEntry(account, mine, "2026-12-21T09:00:00.000000Z");
    await addEntry(account, other, "2026-12-21T09:30:00.000000Z");
    expect(await readAll(account, mine, 10, { since: t(20), until: t(23) })).toEqual([own]);
  });

  it("never gives a record of another account, and answers contact_not_found for its contact", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const myContact = await makeContact(mine);
    const theirContact = await makeContact(theirs);
    const own = await addEntry(mine, myContact, "2026-12-21T09:00:00.000000Z");
    await addEntry(theirs, theirContact, "2026-12-21T09:30:00.000000Z");
    expect(await readAll(mine, myContact, 10, { since: t(20), until: t(23) })).toEqual([own]);
    const result = await listConsentsAs(db, caller(mine), {
      contactId: theirContact,
      since: t(20),
      until: t(23),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "contact_not_found" } });
  });

  it("gives all records when no time is sent", async () => {
    const account = await makeAccount();
    const contact = await makeContact(account);
    const one = await addEntry(account, contact, "2026-01-01T09:00:00.000000Z");
    const two = await addEntry(account, contact, "2026-12-31T09:00:00.000000Z");
    expect(await readAll(account, contact, 10)).toEqual([two, one]);
  });
});
