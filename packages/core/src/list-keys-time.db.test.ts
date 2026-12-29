import { accounts, activityLogEntries, apiKeys, createDb, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listKeysAs } from "./list-keys.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("listKeysAs with a time range", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Keys Time ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["keys:read"],
  });

  // Adds one key row. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addKey(accountId: string, at: string, options: { revoked?: boolean } = {}) {
    const n = ++counter;
    const [key] = await db
      .insert(apiKeys)
      .values({
        accountId,
        name: `Example key ${n}`,
        // A hash that no real key has.
        keyHash: `${"e".repeat(60)}${String(n).padStart(4, "0")}`,
        last4: "ab12",
        scopes: ["emails:read"],
        ...(options.revoked === true ? { revokedAt: new Date("2026-12-23T09:00:00Z") } : {}),
      })
      .returning();
    if (!key) throw new Error("Setup failed.");
    await db.execute(sql`update api_keys set created_at = ${at}::timestamptz where id = ${key.id}`);
    return key.id;
  }

  // Reads every page until the end, with the page size given, and gives the IDs in order.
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

  const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);

  it("filters by time: since is included and until is not", async () => {
    const account = await makeAccount();
    const d20 = await addKey(account, "2026-12-20T09:00:00.000000Z");
    const d21 = await addKey(account, "2026-12-21T09:00:00.000000Z");
    const d22 = await addKey(account, "2026-12-22T09:00:00.000000Z");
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
      ids.push(await addKey(account, `2026-12-${day}T09:00:00.000000Z`));
    }
    // since day 12, until day 16: days 12, 13, 14, 15, newest first.
    const expected = [ids[5], ids[4], ids[3], ids[2]];
    expect(await readAll(account, 1, { since: t(12), until: t(16) })).toEqual(expected);
    expect(await readAll(account, 3, { since: t(12), until: t(16) })).toEqual(expected);
  });

  it("works with the status filter, and the time is the time the key was made, not the time it was revoked", async () => {
    const account = await makeAccount();
    await addKey(account, "2026-12-21T09:00:00.000000Z");
    const revoked = await addKey(account, "2026-12-21T10:00:00.000000Z", { revoked: true });
    await addKey(account, "2026-12-25T10:00:00.000000Z", { revoked: true });
    expect(await readAll(account, 10, { status: "revoked", since: t(20), until: t(23) })).toEqual([
      revoked,
    ]);
  });

  it("puts a key one microsecond before or after the edge on the right side", async () => {
    const account = await makeAccount();
    const justBefore = await addKey(account, "2026-12-22T08:59:59.999999Z");
    const justAfter = await addKey(account, "2026-12-22T09:00:00.000001Z");
    expect(await readAll(account, 10, { until: t(22) })).toEqual([justBefore]);
    expect(await readAll(account, 10, { since: t(22) })).toEqual([justAfter]);
  });

  it("never gives a key of another account inside the window", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addKey(mine, "2026-12-21T09:00:00.000000Z");
    await addKey(theirs, "2026-12-21T09:30:00.000000Z");
    expect(await readAll(mine, 10, { since: t(20), until: t(23) })).toEqual([own]);
  });

  it("gives all keys when no time is sent", async () => {
    const account = await makeAccount();
    const one = await addKey(account, "2026-01-01T09:00:00.000000Z");
    const two = await addKey(account, "2026-12-31T09:00:00.000000Z");
    expect(await readAll(account, 10)).toEqual([two, one]);
  });

  it("never shows the hash of a key inside a window", async () => {
    const account = await makeAccount();
    await addKey(account, "2026-12-21T09:00:00.000000Z");
    const result = await listKeysAs(db, caller(account), { since: t(20), until: t(23) });
    expect(JSON.stringify(result)).not.toContain("eeeeeeeeee");
  });
});
