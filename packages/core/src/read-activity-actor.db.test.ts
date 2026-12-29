import { accounts, activityLogEntries, createDb, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { readActivityAs } from "./read-activity.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("readActivityAs by actor", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Activity Actor ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  // Adds one entry made at `at`, to the microsecond, as Postgres text.
  async function addEntry(
    accountId: string,
    at: string,
    actorId: string | null,
    actorType: "person" | "agent" | "key" | "system" = "key",
  ) {
    const [row] = await db
      .insert(activityLogEntries)
      .values({ accountId, actorType, actorId, action: "example.action" })
      .returning();
    if (!row) throw new Error("Setup failed.");
    await db.execute(
      sql`update activity_log_entries set created_at = ${at}::timestamptz where id = ${row.id}`,
    );
    return row.id;
  }

  const caller = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["activity:read"],
  });

  async function readAll(accountId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await readActivityAs(db, caller(accountId), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.entries.map((entry) => entry.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const KEY_ONE = "key_actoroneaaaaaaaaaaaaaa";
  const KEY_TWO = "key_actortwobbbbbbbbbbbbbb";

  it("gives only the entries of that actor, newest first", async () => {
    const account = await makeAccount();
    const one1 = await addEntry(account, "2026-12-20T09:00:00.000000Z", KEY_ONE);
    await addEntry(account, "2026-12-21T09:00:00.000000Z", KEY_TWO);
    const one2 = await addEntry(account, "2026-12-22T09:00:00.000000Z", KEY_ONE);
    await addEntry(account, "2026-12-23T09:00:00.000000Z", null, "system");
    expect(await readAll(account, 10, { actorId: KEY_ONE })).toEqual([one2, one1]);
    expect(await readAll(account, 10, { actorId: KEY_TWO })).toHaveLength(1);
  });

  it("matches the whole ID, not a part of it", async () => {
    const account = await makeAccount();
    await addEntry(account, "2026-12-20T09:00:00.000000Z", KEY_ONE);
    expect(await readAll(account, 10, { actorId: "key_actoroneaaaa" })).toEqual([]);
    expect(await readAll(account, 10, { actorId: `${KEY_ONE}x` })).toEqual([]);
    expect(await readAll(account, 10, { actorId: KEY_ONE.toUpperCase() })).toEqual([]);
  });

  it("gives the same list in the same order across pages", async () => {
    const account = await makeAccount();
    const ids: string[] = [];
    for (let day = 10; day <= 15; day++) {
      ids.push(await addEntry(account, `2026-12-${day}T09:00:00.000000Z`, KEY_ONE));
      await addEntry(account, `2026-12-${day}T10:00:00.000000Z`, KEY_TWO);
    }
    const expected = [...ids].reverse();
    expect(await readAll(account, 1, { actorId: KEY_ONE })).toEqual(expected);
    expect(await readAll(account, 4, { actorId: KEY_ONE })).toEqual(expected);
  });

  it("works with the actor type and the time range", async () => {
    const account = await makeAccount();
    await addEntry(account, "2026-12-21T09:00:00.000000Z", KEY_ONE, "agent");
    const wanted = await addEntry(account, "2026-12-21T10:00:00.000000Z", KEY_ONE, "key");
    await addEntry(account, "2026-12-25T10:00:00.000000Z", KEY_ONE, "key");
    expect(
      await readAll(account, 10, {
        actorId: KEY_ONE,
        actorType: "key",
        since: t(20),
        until: t(23),
      }),
    ).toEqual([wanted]);
  });

  it("gives an empty page for an actor with no entry", async () => {
    const account = await makeAccount();
    await addEntry(account, "2026-12-20T09:00:00.000000Z", KEY_ONE);
    expect(await readAll(account, 10, { actorId: "key_nobodyhere" })).toEqual([]);
  });

  it("never gives an entry of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEntry(mine, "2026-12-21T09:00:00.000000Z", KEY_ONE);
    await addEntry(theirs, "2026-12-21T09:30:00.000000Z", KEY_ONE);
    expect(await readAll(mine, 10, { actorId: KEY_ONE })).toEqual([own]);
  });

  it("gives all entries when no actor is sent", async () => {
    const account = await makeAccount();
    const one = await addEntry(account, "2026-01-01T09:00:00.000000Z", KEY_ONE);
    const two = await addEntry(account, "2026-12-31T09:00:00.000000Z", null, "system");
    expect(await readAll(account, 10)).toEqual([two, one]);
  });

  it("still checks the scope when an actor is sent", async () => {
    const account = await makeAccount();
    const result = await readActivityAs(
      db,
      { ...caller(account), scopes: ["emails:read"] },
      { actorId: KEY_ONE },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });
});
