import { accounts, activityLogEntries, createDb, type Db, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { readActivityAs } from "./read-activity.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Actor = "person" | "agent" | "key" | "system";
const MESSAGE =
  "This API key cannot read the activity log. Use a key with the activity:read scope.";

describe("readActivityAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Activity ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["activity:read"],
  ): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  // Adds one entry. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addEntry(
    accountId: string,
    options: {
      at?: string;
      id?: string;
      actorType?: Actor;
      actorId?: string | null;
      action?: string;
      targetType?: string | null;
      targetId?: string | null;
    } = {},
  ) {
    const [entry] = await db
      .insert(activityLogEntries)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId,
        actorType: options.actorType ?? "key",
        actorId: options.actorId === undefined ? "key_example" : options.actorId,
        action: options.action ?? `thing.done${++counter}`,
        targetType: options.targetType === undefined ? "message" : options.targetType,
        targetId: options.targetId === undefined ? `msg_${counter}` : options.targetId,
      })
      .returning();
    if (!entry) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update activity_log_entries set created_at = ${options.at}::timestamptz where id = ${entry.id}`,
      );
    }
    return entry.id;
  }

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

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for an account with no entry", async () => {
    const account = await makeAccount();
    expect(await readActivityAs(db, caller(account), {})).toEqual({
      ok: true,
      entries: [],
      nextCursor: null,
    });
  });

  it("gives each entry with its actor, action, target and time, and nothing else", async () => {
    const account = await makeAccount();
    const id = await addEntry(account, {
      actorType: "agent",
      actorId: "key_abc",
      action: "stream.paused.marketing",
      targetType: "stream",
      targetId: "pau_abc",
    });
    expect(await readActivityAs(db, caller(account), {})).toEqual({
      ok: true,
      entries: [
        {
          id,
          actorType: "agent",
          actorId: "key_abc",
          action: "stream.paused.marketing",
          targetType: "stream",
          targetId: "pau_abc",
          createdAt: expect.any(Date),
        },
      ],
      nextCursor: null,
    });
  });

  it("gives null for a system actor with no ID and an action with no target", async () => {
    const account = await makeAccount();
    await addEntry(account, {
      actorType: "system",
      actorId: null,
      targetType: null,
      targetId: null,
    });
    const result = await readActivityAs(db, caller(account), {});
    expect(result.ok && result.entries[0]).toMatchObject({
      actorType: "system",
      actorId: null,
      targetType: null,
      targetId: null,
    });
  });

  it("gives the newest entry first", async () => {
    const account = await makeAccount();
    const old = await addEntry(account, { at: "2026-12-20T09:00:00.000000Z" });
    const newer = await addEntry(account, { at: "2026-12-22T09:00:00.000000Z" });
    const middle = await addEntry(account, { at: "2026-12-21T09:00:00.000000Z" });
    const result = await readActivityAs(db, caller(account), {});
    expect(result.ok && result.entries.map((entry) => entry.id)).toEqual([newer, middle, old]);
  });

  it("walks every entry once, in order, across pages of different sizes", async () => {
    const account = await makeAccount();
    const made: string[] = [];
    for (let day = 1; day <= 7; day++) {
      made.push(await addEntry(account, { at: `2026-12-0${day}T09:00:00.000000Z` }));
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
    expect(await readAll(account, 1)).toEqual([c, b, a]);
  });

  it("does not skip or repeat entries at the very same moment, and breaks the tie by ID", async () => {
    const account = await makeAccount();
    // The IDs are chosen, and made in a different order than their sort order, so the order that
    // Postgres stores the rows in is not the order that we must give them in.
    const idOf = (suffix: string) => `act_${"A".repeat(23)}${suffix}`;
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
        const result = await readActivityAs(tx as unknown as Db, caller(account), {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.entries.map((entry) => entry.id));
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
    const exact = await readActivityAs(db, caller(account), { limit: 2 });
    const short = await readActivityAs(db, caller(account), { limit: 1 });
    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const account = await makeAccount();
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addEntry(account);
    const result = await readActivityAs(db, caller(account), {});
    expect(result.ok && result.entries).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("filters by actor type, and the filter works with the cursor", async () => {
    const account = await makeAccount();
    const p1 = await addEntry(account, { actorType: "person", at: "2026-12-20T09:00:00.000000Z" });
    const k1 = await addEntry(account, { actorType: "key", at: "2026-12-21T09:00:00.000000Z" });
    const p2 = await addEntry(account, { actorType: "person", at: "2026-12-22T09:00:00.000000Z" });
    const a1 = await addEntry(account, { actorType: "agent", at: "2026-12-23T09:00:00.000000Z" });
    const s1 = await addEntry(account, {
      actorType: "system",
      actorId: null,
      at: "2026-12-24T09:00:00.000000Z",
    });
    expect(await readAll(account, 1, { actorType: "person" })).toEqual([p2, p1]);
    expect(await readAll(account, 5, { actorType: "key" })).toEqual([k1]);
    expect(await readAll(account, 5, { actorType: "agent" })).toEqual([a1]);
    expect(await readAll(account, 5, { actorType: "system" })).toEqual([s1]);
  });

  it("filters by action, exactly", async () => {
    const account = await makeAccount();
    const a = await addEntry(account, {
      action: "api_key.created",
      at: "2026-12-20T09:00:00.000000Z",
    });
    await addEntry(account, { action: "api_key.created.extra", at: "2026-12-21T09:00:00.000000Z" });
    await addEntry(account, { action: "api_key.revoked", at: "2026-12-22T09:00:00.000000Z" });
    const a2 = await addEntry(account, {
      action: "api_key.created",
      at: "2026-12-23T09:00:00.000000Z",
    });
    expect(await readAll(account, 1, { action: "api_key.created" })).toEqual([a2, a]);
    expect(await readAll(account, 5, { action: "api_key" })).toEqual([]);
  });

  it("filters by target type and target ID", async () => {
    const account = await makeAccount();
    const m1 = await addEntry(account, {
      targetType: "message",
      targetId: "msg_one",
      at: "2026-12-20T09:00:00.000000Z",
    });
    const m2 = await addEntry(account, {
      targetType: "message",
      targetId: "msg_two",
      at: "2026-12-21T09:00:00.000000Z",
    });
    const k1 = await addEntry(account, {
      targetType: "api_key",
      targetId: "key_one",
      at: "2026-12-22T09:00:00.000000Z",
    });
    expect(await readAll(account, 5, { targetType: "message" })).toEqual([m2, m1]);
    expect(await readAll(account, 5, { targetType: "api_key" })).toEqual([k1]);
    expect(await readAll(account, 5, { targetId: "msg_two" })).toEqual([m2]);
    expect(await readAll(account, 5, { targetType: "message", targetId: "key_one" })).toEqual([]);
  });

  it("combines every filter", async () => {
    const account = await makeAccount();
    const hit = await addEntry(account, {
      actorType: "key",
      action: "message.sent",
      targetType: "message",
      targetId: "msg_hit",
    });
    await addEntry(account, {
      actorType: "person",
      action: "message.sent",
      targetType: "message",
      targetId: "msg_hit",
    });
    await addEntry(account, {
      actorType: "key",
      action: "message.failed",
      targetType: "message",
      targetId: "msg_hit",
    });
    expect(
      await readAll(account, 5, {
        actorType: "key",
        action: "message.sent",
        targetType: "message",
        targetId: "msg_hit",
      }),
    ).toEqual([hit]);
  });

  it("never gives an entry of another account, and a cursor does not reach into one", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEntry(mine, { at: "2026-12-21T09:00:00.000000Z" });
    const other = await addEntry(theirs, {
      at: "2026-12-22T09:00:00.000000Z",
      action: "secret.action",
    });
    expect(await readAll(mine, 10)).toEqual([own]);
    const result = await readActivityAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other),
    });
    expect(result.ok && result.entries.map((entry) => entry.id)).toEqual([own]);
    expect(JSON.stringify(await readActivityAs(db, caller(mine), {}))).not.toContain(
      "secret.action",
    );
    expect(await readAll(mine, 10, { action: "secret.action" })).toEqual([]);
  });

  it("refuses a key without the activity:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    await addEntry(account);
    for (const scopes of [
      ["emails:read"],
      ["contacts:read"],
      ["domains:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await readActivityAs(db, caller(account, scopes), {})).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before the limit and the cursor", async () => {
    const account = await makeAccount();
    const result = await readActivityAs(db, caller(account, []), { limit: 0, cursor: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const account = await makeAccount();
      expect(await readActivityAs(db, caller(account), { limit })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit", field: "limit" },
      });
    },
  );

  it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
    const account = await makeAccount();
    expect(await readActivityAs(db, caller(account), { cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_cursor", field: "cursor" },
    });
  });

  it("refuses a cursor made for another list", async () => {
    const account = await makeAccount();
    const result = await readActivityAs(db, caller(account), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "msg_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("does not write to the activity log when it reads it", async () => {
    const account = await makeAccount();
    await addEntry(account);
    await readActivityAs(db, caller(account), {});
    await readActivityAs(db, caller(account), {});
    const rows = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, account));
    expect(rows).toHaveLength(1);
  });
});
