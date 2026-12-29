import { accounts, activityLogEntries, contacts, createDb, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listContactsAs } from "./read-contacts.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("listContactsAs with a time range", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Contacts Time ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["contacts:read"],
  });

  // Adds one contact. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addContact(
    accountId: string,
    at: string,
    status: "never_subscribed" | "subscribed" | "unsubscribed" = "never_subscribed",
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId,
        email: `contacttime${++counter}@example.org`,
        subscriptionStatus: status,
      })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    await db.execute(
      sql`update contacts set created_at = ${at}::timestamptz where id = ${contact.id}`,
    );
    return contact.id;
  }

  // Reads every page until the end, with the page size given, and gives the IDs in order.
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

  const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);

  it("filters by time: since is included and until is not", async () => {
    const account = await makeAccount();
    const d20 = await addContact(account, "2026-12-20T09:00:00.000000Z");
    const d21 = await addContact(account, "2026-12-21T09:00:00.000000Z");
    const d22 = await addContact(account, "2026-12-22T09:00:00.000000Z");
    expect(await readAll(account, 10, { since: t(21) })).toEqual([d22, d21]);
    expect(await readAll(account, 10, { until: t(22) })).toEqual([d21, d20]);
    expect(await readAll(account, 10, { since: t(21), until: t(22) })).toEqual([d21]);
    expect(await readAll(account, 10, { since: t(22), until: t(21) })).toEqual([]);
    expect(await readAll(account, 1, { since: t(20), until: t(23) })).toEqual([d22, d21, d20]);
  });

  it("gives the whole window across pages, newest first", async () => {
    const account = await makeAccount();
    const ids: string[] = [];
    for (let day = 10; day <= 17; day++) {
      ids.push(await addContact(account, `2026-12-${day}T09:00:00.000000Z`));
    }
    // since day 12, until day 16: days 12, 13, 14, 15, newest first.
    const expected = [ids[5], ids[4], ids[3], ids[2]];
    expect(await readAll(account, 1, { since: t(12), until: t(16) })).toEqual(expected);
    expect(await readAll(account, 3, { since: t(12), until: t(16) })).toEqual(expected);
  });

  it("works with the subscription status filter", async () => {
    const account = await makeAccount();
    await addContact(account, "2026-12-21T09:00:00.000000Z", "unsubscribed");
    const wanted = await addContact(account, "2026-12-21T10:00:00.000000Z", "subscribed");
    await addContact(account, "2026-12-25T10:00:00.000000Z", "subscribed");
    expect(
      await readAll(account, 10, {
        subscriptionStatus: "subscribed",
        since: t(20),
        until: t(23),
      }),
    ).toEqual([wanted]);
  });

  it("puts a contact one microsecond before or after the edge on the right side", async () => {
    const account = await makeAccount();
    const justBefore = await addContact(account, "2026-12-22T08:59:59.999999Z");
    const justAfter = await addContact(account, "2026-12-22T09:00:00.000001Z");
    expect(await readAll(account, 10, { until: t(22) })).toEqual([justBefore]);
    expect(await readAll(account, 10, { since: t(22) })).toEqual([justAfter]);
  });

  it("never gives a contact of another account inside the window", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addContact(mine, "2026-12-21T09:00:00.000000Z");
    await addContact(theirs, "2026-12-21T09:30:00.000000Z");
    expect(await readAll(mine, 10, { since: t(20), until: t(23) })).toEqual([own]);
  });

  it("gives all contacts when no time is sent", async () => {
    const account = await makeAccount();
    const one = await addContact(account, "2026-01-01T09:00:00.000000Z");
    const two = await addContact(account, "2026-12-31T09:00:00.000000Z");
    expect(await readAll(account, 10)).toEqual([two, one]);
  });
});
