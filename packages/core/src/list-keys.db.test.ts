import { accounts, activityLogEntries, apiKeys, createDb, type Db, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { createApiKey, type KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { listKeysAs } from "./list-keys.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read API keys. Use a key with the keys:read scope.";

describe("listKeysAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Keys ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (accountId: string, scopes: KeyCaller["scopes"] = ["keys:read"]): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  // A hash that no real key has, so a test can look for it in an answer.
  const hashOf = (n: number) => `${"f".repeat(60)}${String(n).padStart(4, "0")}`;

  // Adds one key row. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addKey(
    accountId: string,
    options: {
      at?: string;
      id?: string;
      name?: string;
      scopes?: string[];
      revoked?: boolean;
      last4?: string;
    } = {},
  ) {
    const n = ++counter;
    const [key] = await db
      .insert(apiKeys)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId,
        name: options.name ?? `Example key ${n}`,
        keyHash: hashOf(n),
        last4: options.last4 ?? "ab12",
        scopes: options.scopes ?? ["emails:read"],
        ...(options.revoked === true ? { revokedAt: new Date("2026-12-23T09:00:00Z") } : {}),
      })
      .returning();
    if (!key) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update api_keys set created_at = ${options.at}::timestamptz where id = ${key.id}`,
      );
    }
    return { id: key.id, hash: hashOf(n) };
  }

  async function readAll(accountId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listKeysAs(db, caller(accountId), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.keys.map((key) => key.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for an account with no key", async () => {
    const account = await makeAccount();
    expect(await listKeysAs(db, caller(account), {})).toEqual({
      ok: true,
      keys: [],
      nextCursor: null,
    });
  });

  it("gives each key with its name, last 4 characters, scopes and times, and nothing else", async () => {
    const account = await makeAccount();
    const key = await addKey(account, {
      name: "Send only",
      last4: "z9Y8",
      scopes: ["emails:send", "emails:read"],
    });
    expect(await listKeysAs(db, caller(account), {})).toEqual({
      ok: true,
      keys: [
        {
          id: key.id,
          name: "Send only",
          last4: "z9Y8",
          scopes: ["emails:send", "emails:read"],
          createdAt: expect.any(Date),
          revokedAt: null,
          pausedAt: null,
          approvalMode: "pending_approval",
          dailyWriteLimit: null,
          expiresAt: null,
        },
      ],
      nextCursor: null,
    });
  });

  it("never gives the hash of a key, and never gives a secret", async () => {
    const account = await makeAccount();
    const row = await addKey(account);
    const made = await createApiKey(db, {
      accountId: account,
      actor: { type: "system" },
      name: "Made with the real function",
      scopes: ["emails:read"],
    });
    if (!made.ok) throw new Error("Setup failed.");
    const text = JSON.stringify(await listKeysAs(db, caller(account), {}));
    expect(text).not.toContain(row.hash);
    expect(text).not.toContain(made.key.secret);
    expect(text).not.toContain(made.key.secret.slice(3));
    expect(text).not.toMatch(/hash/i);
    // The key that was made with the real function is in the list, with the last 4 characters.
    expect(text).toContain(made.key.id);
    expect(text).toContain(made.key.secret.slice(-4));
  });

  it("gives a revoked key with the time it was revoked", async () => {
    const account = await makeAccount();
    const key = await addKey(account, { revoked: true });
    const result = await listKeysAs(db, caller(account), {});
    expect(result.ok && result.keys).toEqual([
      expect.objectContaining({ id: key.id, revokedAt: new Date("2026-12-23T09:00:00.000Z") }),
    ]);
  });

  it("gives the newest key first", async () => {
    const account = await makeAccount();
    const old = await addKey(account, { at: "2026-12-20T09:00:00.000000Z" });
    const newer = await addKey(account, { at: "2026-12-22T09:00:00.000000Z" });
    const middle = await addKey(account, { at: "2026-12-21T09:00:00.000000Z" });
    const result = await listKeysAs(db, caller(account), {});
    expect(result.ok && result.keys.map((key) => key.id)).toEqual([newer.id, middle.id, old.id]);
  });

  it("walks every key once, in order, across pages of different sizes", async () => {
    const account = await makeAccount();
    const made: string[] = [];
    for (let day = 1; day <= 7; day++) {
      made.push((await addKey(account, { at: `2026-12-0${day}T09:00:00.000000Z` })).id);
    }
    for (const limit of [1, 2, 3, 7, 8, 100]) {
      expect(await readAll(account, limit)).toEqual([...made].reverse());
    }
  });

  it("does not skip or repeat keys inside the same millisecond", async () => {
    const account = await makeAccount();
    const a = await addKey(account, { at: "2026-12-22T09:00:00.123100Z" });
    const b = await addKey(account, { at: "2026-12-22T09:00:00.123456Z" });
    const c = await addKey(account, { at: "2026-12-22T09:00:00.123999Z" });
    expect(await readAll(account, 1)).toEqual([c.id, b.id, a.id]);
  });

  it("does not skip or repeat keys at the very same moment, and breaks the tie by ID", async () => {
    const account = await makeAccount();
    // The IDs are chosen, and made in a different order than their sort order, so the order that
    // Postgres stores the rows in is not the order that we must give them in.
    const idOf = (suffix: string) => `key_${"A".repeat(23)}${suffix}`;
    for (const suffix of ["c", "a", "e", "b", "d"]) {
      await addKey(account, { id: idOf(suffix), at: "2026-12-22T09:00:00.500000Z" });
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
        const result = await listKeysAs(tx as unknown as Db, caller(account), {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.keys.map((key) => key.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(ids).toEqual(expected);
    });
  });

  it("says there is a next page only when there is one", async () => {
    const account = await makeAccount();
    await addKey(account);
    await addKey(account);
    const exact = await listKeysAs(db, caller(account), { limit: 2 });
    const short = await listKeysAs(db, caller(account), { limit: 1 });
    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const account = await makeAccount();
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addKey(account);
    const result = await listKeysAs(db, caller(account), {});
    expect(result.ok && result.keys).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("filters by status, and the filter works with the cursor", async () => {
    const account = await makeAccount();
    const a1 = await addKey(account, { at: "2026-12-20T09:00:00.000000Z" });
    const r1 = await addKey(account, { revoked: true, at: "2026-12-21T09:00:00.000000Z" });
    const a2 = await addKey(account, { at: "2026-12-22T09:00:00.000000Z" });
    const r2 = await addKey(account, { revoked: true, at: "2026-12-23T09:00:00.000000Z" });
    expect(await readAll(account, 1, { status: "active" })).toEqual([a2.id, a1.id]);
    expect(await readAll(account, 1, { status: "revoked" })).toEqual([r2.id, r1.id]);
    expect(await readAll(account, 10, {})).toEqual([r2.id, a2.id, r1.id, a1.id]);
  });

  it("never gives a key of another account, and a cursor does not reach into one", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addKey(mine, { at: "2026-12-21T09:00:00.000000Z" });
    const other = await addKey(theirs, { at: "2026-12-22T09:00:00.000000Z", name: "Secret name" });
    expect(await readAll(mine, 10)).toEqual([own.id]);
    const result = await listKeysAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other.id),
    });
    expect(result.ok && result.keys.map((key) => key.id)).toEqual([own.id]);
    expect(JSON.stringify(await listKeysAs(db, caller(mine), {}))).not.toContain("Secret name");
  });

  it("refuses a key without the keys:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    await addKey(account);
    for (const scopes of [
      ["emails:read"],
      ["activity:read"],
      ["domains:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await listKeysAs(db, caller(account, scopes), {})).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before the limit and the cursor", async () => {
    const account = await makeAccount();
    const result = await listKeysAs(db, caller(account, []), { limit: 0, cursor: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const account = await makeAccount();
      expect(await listKeysAs(db, caller(account), { limit })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit", field: "limit" },
      });
    },
  );

  it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
    const account = await makeAccount();
    expect(await listKeysAs(db, caller(account), { cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_cursor", field: "cursor" },
    });
  });

  it("refuses a cursor made for another list", async () => {
    const account = await makeAccount();
    const result = await listKeysAs(db, caller(account), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "act_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    await addKey(account);
    await listKeysAs(db, caller(account), {});
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
