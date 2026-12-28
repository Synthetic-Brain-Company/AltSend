import {
  accounts,
  activityLogEntries,
  createDb,
  type Db,
  eq,
  sql,
  streamPauses,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { listPausesAs } from "./list-pauses.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read emails. Use a key with the emails:read scope.";
const LIFTED = new Date("2026-12-30T09:00:00Z");

describe("listPausesAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Pauses ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (accountId: string, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  // Adds one pause. A stream may have only one active pause, so a pause is lifted unless the test
  // says it is active. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addPause(
    accountId: string,
    options: {
      at?: string;
      id?: string;
      stream?: "transactional" | "marketing";
      reason?: "bounce_rate" | "complaint_rate" | "ses_block";
      active?: boolean;
    } = {},
  ) {
    const [row] = await db
      .insert(streamPauses)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId,
        stream: options.stream ?? "marketing",
        reason: options.reason ?? "bounce_rate",
        ...(options.active === true ? {} : { liftedAt: LIFTED }),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update stream_pauses set created_at = ${options.at}::timestamptz where id = ${row.id}`,
      );
    }
    return row.id;
  }

  async function readAll(accountId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listPausesAs(db, caller(accountId), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.pauses.map((pause) => pause.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for an account with no pause", async () => {
    const account = await makeAccount();
    expect(await listPausesAs(db, caller(account), {})).toEqual({
      ok: true,
      pauses: [],
      nextCursor: null,
    });
  });

  it("gives each pause with its stream, reason and times, and nothing else", async () => {
    const account = await makeAccount();
    const lifted = await addPause(account, {
      stream: "transactional",
      reason: "ses_block",
      at: "2026-12-21T09:00:00.000000Z",
    });
    const active = await addPause(account, {
      stream: "marketing",
      reason: "complaint_rate",
      active: true,
      at: "2026-12-22T09:00:00.000000Z",
    });
    expect(await listPausesAs(db, caller(account), {})).toEqual({
      ok: true,
      pauses: [
        {
          id: active,
          stream: "marketing",
          reason: "complaint_rate",
          pausedAt: new Date("2026-12-22T09:00:00.000Z"),
          liftedAt: null,
        },
        {
          id: lifted,
          stream: "transactional",
          reason: "ses_block",
          pausedAt: new Date("2026-12-21T09:00:00.000Z"),
          liftedAt: LIFTED,
        },
      ],
      nextCursor: null,
    });
  });

  it("gives the newest pause first", async () => {
    const account = await makeAccount();
    const old = await addPause(account, { at: "2026-12-20T09:00:00.000000Z" });
    const newer = await addPause(account, { at: "2026-12-22T09:00:00.000000Z" });
    const middle = await addPause(account, { at: "2026-12-21T09:00:00.000000Z" });
    const result = await listPausesAs(db, caller(account), {});
    expect(result.ok && result.pauses.map((pause) => pause.id)).toEqual([newer, middle, old]);
  });

  it("walks every pause once, in order, across pages of different sizes", async () => {
    const account = await makeAccount();
    const made: string[] = [];
    for (let day = 1; day <= 7; day++) {
      made.push(await addPause(account, { at: `2026-12-0${day}T09:00:00.000000Z` }));
    }
    for (const limit of [1, 2, 3, 7, 8, 100]) {
      expect(await readAll(account, limit)).toEqual([...made].reverse());
    }
  });

  it("does not skip or repeat pauses inside the same millisecond", async () => {
    const account = await makeAccount();
    const a = await addPause(account, { at: "2026-12-22T09:00:00.123100Z" });
    const b = await addPause(account, { at: "2026-12-22T09:00:00.123456Z" });
    const c = await addPause(account, { at: "2026-12-22T09:00:00.123999Z" });
    expect(await readAll(account, 1)).toEqual([c, b, a]);
  });

  it("does not skip or repeat pauses at the very same moment, and breaks the tie by ID", async () => {
    const account = await makeAccount();
    // The IDs are chosen, and made in a different order than their sort order, so the order that
    // Postgres stores the rows in is not the order that we must give them in.
    const idOf = (suffix: string) => `pau_${"A".repeat(23)}${suffix}`;
    for (const suffix of ["c", "a", "e", "b", "d"]) {
      await addPause(account, { id: idOf(suffix), at: "2026-12-22T09:00:00.500000Z" });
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
        const result = await listPausesAs(tx as unknown as Db, caller(account), {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.pauses.map((pause) => pause.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(ids).toEqual(expected);
    });
  });

  it("says there is a next page only when there is one", async () => {
    const account = await makeAccount();
    await addPause(account);
    await addPause(account);
    const exact = await listPausesAs(db, caller(account), { limit: 2 });
    const short = await listPausesAs(db, caller(account), { limit: 1 });
    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const account = await makeAccount();
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addPause(account);
    const result = await listPausesAs(db, caller(account), {});
    expect(result.ok && result.pauses).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("filters by stream, and the filter works with the cursor", async () => {
    const account = await makeAccount();
    const m1 = await addPause(account, { stream: "marketing", at: "2026-12-20T09:00:00.000000Z" });
    const t1 = await addPause(account, {
      stream: "transactional",
      at: "2026-12-21T09:00:00.000000Z",
    });
    const m2 = await addPause(account, { stream: "marketing", at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(account, 1, { stream: "marketing" })).toEqual([m2, m1]);
    expect(await readAll(account, 5, { stream: "transactional" })).toEqual([t1]);
    expect(await readAll(account, 5, {})).toEqual([m2, t1, m1]);
  });

  it("filters by status, and the filter works with the cursor", async () => {
    const account = await makeAccount();
    const l1 = await addPause(account, { at: "2026-12-20T09:00:00.000000Z" });
    const l2 = await addPause(account, { at: "2026-12-21T09:00:00.000000Z" });
    const a1 = await addPause(account, {
      stream: "marketing",
      active: true,
      at: "2026-12-22T09:00:00.000000Z",
    });
    const a2 = await addPause(account, {
      stream: "transactional",
      active: true,
      at: "2026-12-23T09:00:00.000000Z",
    });
    expect(await readAll(account, 1, { status: "active" })).toEqual([a2, a1]);
    expect(await readAll(account, 1, { status: "lifted" })).toEqual([l2, l1]);
    expect(await readAll(account, 10, {})).toEqual([a2, a1, l2, l1]);
  });

  it("combines the stream and the status", async () => {
    const account = await makeAccount();
    await addPause(account, { stream: "marketing", at: "2026-12-20T09:00:00.000000Z" });
    const hit = await addPause(account, {
      stream: "transactional",
      active: true,
      at: "2026-12-21T09:00:00.000000Z",
    });
    await addPause(account, { stream: "transactional", at: "2026-12-19T09:00:00.000000Z" });
    expect(await readAll(account, 5, { stream: "transactional", status: "active" })).toEqual([hit]);
  });

  it("never gives a pause of another account, and a cursor does not reach into one", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addPause(mine, { at: "2026-12-21T09:00:00.000000Z" });
    const other = await addPause(theirs, { at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(mine, 10)).toEqual([own]);
    const result = await listPausesAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other),
    });
    expect(result.ok && result.pauses.map((pause) => pause.id)).toEqual([own]);
  });

  it("refuses a key without the emails:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    await addPause(account);
    for (const scopes of [
      ["contacts:read"],
      ["domains:read"],
      ["activity:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await listPausesAs(db, caller(account, scopes), {})).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before the limit and the cursor", async () => {
    const account = await makeAccount();
    const result = await listPausesAs(db, caller(account, []), { limit: 0, cursor: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const account = await makeAccount();
      expect(await listPausesAs(db, caller(account), { limit })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit", field: "limit" },
      });
    },
  );

  it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
    const account = await makeAccount();
    expect(await listPausesAs(db, caller(account), { cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_cursor", field: "cursor" },
    });
  });

  it("refuses a cursor made for another list", async () => {
    const account = await makeAccount();
    const result = await listPausesAs(db, caller(account), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "key_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    await addPause(account);
    await listPausesAs(db, caller(account), {});
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
