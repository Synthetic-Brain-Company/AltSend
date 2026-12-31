import {
  accounts,
  activityLogEntries,
  createDb,
  type Db,
  eq,
  sql,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { listSuppressionsAs } from "./list-suppressions.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Reason = "unsubscribe" | "bounce" | "complaint" | "manual" | "soft_bounce";
type Scope = "all" | "marketing";
const MESSAGE = "This API key cannot read suppressions. Use a key with the contacts:read scope.";

describe("listSuppressionsAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Suppressions ${++counter}` })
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

  // Adds one entry. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addEntry(
    accountId: string,
    options: { at?: string; reason?: Reason; scope?: Scope; id?: string; email?: string } = {},
  ) {
    const email = options.email ?? `blocked${++counter}@example.org`;
    const [entry] = await db
      .insert(suppressions)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId,
        email,
        reason: options.reason ?? "bounce",
        scope: options.scope ?? "all",
      })
      .returning();
    if (!entry) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update suppressions set created_at = ${options.at}::timestamptz where id = ${entry.id}`,
      );
    }
    return { id: entry.id, email };
  }

  async function readAll(accountId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listSuppressionsAs(db, caller(accountId), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.suppressions.map((entry) => entry.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for an account with no entry", async () => {
    const account = await makeAccount();
    expect(await listSuppressionsAs(db, caller(account), {})).toEqual({
      ok: true,
      suppressions: [],
      nextCursor: null,
    });
  });

  it("gives each entry with its address, reason, scope and time, and nothing else", async () => {
    const account = await makeAccount();
    const entry = await addEntry(account, { reason: "unsubscribe", scope: "marketing" });
    expect(await listSuppressionsAs(db, caller(account), {})).toEqual({
      ok: true,
      suppressions: [
        {
          id: entry.id,
          email: entry.email,
          reason: "unsubscribe",
          scope: "marketing",
          createdAt: expect.any(Date),
        },
      ],
      nextCursor: null,
    });
  });

  it("gives the newest entry first", async () => {
    const account = await makeAccount();
    const old = await addEntry(account, { at: "2026-12-20T09:00:00.000000Z" });
    const newer = await addEntry(account, { at: "2026-12-22T09:00:00.000000Z" });
    const middle = await addEntry(account, { at: "2026-12-21T09:00:00.000000Z" });
    const result = await listSuppressionsAs(db, caller(account), {});
    expect(result.ok && result.suppressions.map((entry) => entry.id)).toEqual([
      newer.id,
      middle.id,
      old.id,
    ]);
  });

  it("walks every entry once, in order, across pages of different sizes", async () => {
    const account = await makeAccount();
    const made: string[] = [];
    for (let day = 1; day <= 7; day++) {
      made.push((await addEntry(account, { at: `2026-12-0${day}T09:00:00.000000Z` })).id);
    }
    for (const limit of [1, 2, 3, 7, 8, 100]) {
      expect(await readAll(account, limit)).toEqual([...made].reverse());
    }
  });

  it("does not skip or repeat entries inside the same millisecond", async () => {
    const account = await makeAccount();
    const a = await addEntry(account, { at: "2026-12-22T09:00:00.123100Z" });
    const b = await addEntry(account, { at: "2026-12-22T09:00:00.123456Z" });
    const c = await addEntry(account, { at: "2026-12-22T09:00:00.123999Z" });
    expect(await readAll(account, 1)).toEqual([c.id, b.id, a.id]);
  });

  it("does not skip or repeat entries at the very same moment, and breaks the tie by ID", async () => {
    const account = await makeAccount();
    // The IDs are chosen, and made in a different order than their sort order, so the order that
    // Postgres stores the rows in is not the order that we must give them in.
    const idOf = (suffix: string) => `sup_${"A".repeat(23)}${suffix}`;
    for (const suffix of ["c", "a", "e", "b", "d"]) {
      await addEntry(account, { id: idOf(suffix), at: "2026-12-22T09:00:00.500000Z" });
    }
    const expected = ["e", "d", "c", "b", "a"].map(idOf);
    expect(await readAll(account, 2)).toEqual(expected);
    expect(await readAll(account, 1)).toEqual(expected);

    // Read again with the indexes switched off, inside one transaction, so the check does not
    // depend on the plan that Postgres picks.
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_indexscan = off`);
      await tx.execute(sql`set local enable_bitmapscan = off`);
      await tx.execute(sql`set local enable_indexonlyscan = off`);
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const result = await listSuppressionsAs(tx as unknown as Db, caller(account), {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.suppressions.map((entry) => entry.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(ids).toEqual(expected);
    });
  });

  it("says there is a next page only when there is one", async () => {
    const account = await makeAccount();
    await addEntry(account);
    await addEntry(account);
    const exact = await listSuppressionsAs(db, caller(account), { limit: 2 });
    const short = await listSuppressionsAs(db, caller(account), { limit: 1 });
    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const account = await makeAccount();
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addEntry(account);
    const result = await listSuppressionsAs(db, caller(account), {});
    expect(result.ok && result.suppressions).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("filters by reason, and the filter works with the cursor", async () => {
    const account = await makeAccount();
    const b1 = await addEntry(account, { reason: "bounce", at: "2026-12-20T09:00:00.000000Z" });
    const u1 = await addEntry(account, {
      reason: "unsubscribe",
      scope: "marketing",
      at: "2026-12-21T09:00:00.000000Z",
    });
    const b2 = await addEntry(account, { reason: "bounce", at: "2026-12-22T09:00:00.000000Z" });
    const c1 = await addEntry(account, { reason: "complaint", at: "2026-12-23T09:00:00.000000Z" });
    const m1 = await addEntry(account, { reason: "manual", at: "2026-12-24T09:00:00.000000Z" });
    const s1 = await addEntry(account, {
      reason: "soft_bounce",
      scope: "marketing",
      at: "2026-12-25T09:00:00.000000Z",
    });
    expect(await readAll(account, 5, { reason: "soft_bounce" })).toEqual([s1.id]);
    expect(await readAll(account, 1, { reason: "bounce" })).toEqual([b2.id, b1.id]);
    expect(await readAll(account, 5, { reason: "unsubscribe" })).toEqual([u1.id]);
    expect(await readAll(account, 5, { reason: "complaint" })).toEqual([c1.id]);
    expect(await readAll(account, 5, { reason: "manual" })).toEqual([m1.id]);
  });

  it("filters by scope, and both filters work together", async () => {
    const account = await makeAccount();
    const all1 = await addEntry(account, {
      reason: "bounce",
      scope: "all",
      at: "2026-12-20T09:00:00.000000Z",
    });
    const mkt1 = await addEntry(account, {
      reason: "unsubscribe",
      scope: "marketing",
      at: "2026-12-21T09:00:00.000000Z",
    });
    const mkt2 = await addEntry(account, {
      reason: "manual",
      scope: "marketing",
      at: "2026-12-22T09:00:00.000000Z",
    });
    expect(await readAll(account, 5, { scope: "marketing" })).toEqual([mkt2.id, mkt1.id]);
    expect(await readAll(account, 5, { scope: "all" })).toEqual([all1.id]);
    expect(await readAll(account, 5, { scope: "marketing", reason: "unsubscribe" })).toEqual([
      mkt1.id,
    ]);
    expect(await readAll(account, 5, { scope: "all", reason: "unsubscribe" })).toEqual([]);
  });

  it("never gives an entry of another account, and a cursor does not reach into one", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEntry(mine, { at: "2026-12-21T09:00:00.000000Z" });
    const other = await addEntry(theirs, { at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(mine, 10)).toEqual([own.id]);
    const result = await listSuppressionsAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other.id),
    });
    expect(result.ok && result.suppressions.map((entry) => entry.id)).toEqual([own.id]);
    const text = JSON.stringify(await listSuppressionsAs(db, caller(mine), {}));
    expect(text).not.toContain(other.email);
  });

  it("lets two accounts block the same address, and gives each only its own", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const email = `shared${++counter}@example.org`;
    const own = await addEntry(mine, { email });
    const other = await addEntry(theirs, { email });
    expect(await readAll(mine, 10)).toEqual([own.id]);
    expect(await readAll(theirs, 10)).toEqual([other.id]);
  });

  it("refuses a key without the contacts:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    await addEntry(account);
    for (const scopes of [["emails:read"], ["domains:read"], []] as KeyCaller["scopes"][]) {
      expect(await listSuppressionsAs(db, caller(account, scopes), {})).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before the limit and the cursor", async () => {
    const account = await makeAccount();
    const result = await listSuppressionsAs(db, caller(account, []), { limit: 0, cursor: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const account = await makeAccount();
      expect(await listSuppressionsAs(db, caller(account), { limit })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit", field: "limit" },
      });
    },
  );

  it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
    const account = await makeAccount();
    expect(await listSuppressionsAs(db, caller(account), { cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_cursor", field: "cursor" },
    });
  });

  it("refuses a cursor made for another list", async () => {
    const account = await makeAccount();
    const result = await listSuppressionsAs(db, caller(account), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "ctc_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    await addEntry(account);
    await listSuppressionsAs(db, caller(account), {});
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
