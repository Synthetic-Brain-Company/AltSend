import {
  accounts,
  activityLogEntries,
  createDb,
  type Db,
  domains,
  eq,
  senderIdentities,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { listSendersAs } from "./list-senders.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read domains. Use a key with the domains:read scope.";

describe("listSendersAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Senders ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  // Makes a verified domain for an account.
  async function addDomain(accountId: string) {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `site${++counter}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return { id: domain.id, name: domain.name };
  }

  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["domains:read"],
  ): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  // Adds one sender. `at` sets the time it was made, to the microsecond, as Postgres text. It makes a
  // domain for it, unless one is given.
  async function addEntry(
    accountId: string,
    options: {
      at?: string;
      id?: string;
      domain?: { id: string; name: string };
      name?: string;
    } = {},
  ) {
    const domain = options.domain ?? (await addDomain(accountId));
    const email = `hello${++counter}@${domain.name}`;
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId,
        domainId: domain.id,
        fromEmail: email,
        fromName: options.name ?? "Example Team",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update sender_identities set created_at = ${options.at}::timestamptz where id = ${sender.id}`,
      );
    }
    return { id: sender.id, email, domainId: domain.id };
  }

  async function readAll(accountId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listSendersAs(db, caller(accountId), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.senders.map((entry) => entry.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page and no cursor for an account with no sender", async () => {
    const account = await makeAccount();
    expect(await listSendersAs(db, caller(account), {})).toEqual({
      ok: true,
      senders: [],
      nextCursor: null,
    });
  });

  it("gives each sender with its ID, domain, address and name, and nothing else", async () => {
    const account = await makeAccount();
    const sender = await addEntry(account, { name: "Example Team" });
    expect(await listSendersAs(db, caller(account), {})).toEqual({
      ok: true,
      senders: [
        {
          id: sender.id,
          domainId: sender.domainId,
          fromEmail: sender.email,
          fromName: "Example Team",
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
    const result = await listSendersAs(db, caller(account), {});
    expect(result.ok && result.senders.map((entry) => entry.id)).toEqual([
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
    const idOf = (suffix: string) => `snd_${"A".repeat(23)}${suffix}`;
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
        const result = await listSendersAs(tx as unknown as Db, caller(account), {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        ids.push(...result.senders.map((entry) => entry.id));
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
    const exact = await listSendersAs(db, caller(account), { limit: 2 });
    const short = await listSendersAs(db, caller(account), { limit: 1 });
    expect(exact.ok && exact.nextCursor).toBeNull();
    expect(short.ok && typeof short.nextCursor).toBe("string");
  });

  it("gives a page of the default size when the limit is not given", async () => {
    const account = await makeAccount();
    for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addEntry(account);
    const result = await listSendersAs(db, caller(account), {});
    expect(result.ok && result.senders).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(result.ok && result.nextCursor).not.toBeNull();
  });

  it("filters by domain, and the filter works with the cursor", async () => {
    const account = await makeAccount();
    const one = await addDomain(account);
    const two = await addDomain(account);
    const a1 = await addEntry(account, { domain: one, at: "2026-12-20T09:00:00.000000Z" });
    const b1 = await addEntry(account, { domain: two, at: "2026-12-21T09:00:00.000000Z" });
    const a2 = await addEntry(account, { domain: one, at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(account, 1, { domainId: one.id })).toEqual([a2.id, a1.id]);
    expect(await readAll(account, 5, { domainId: two.id })).toEqual([b1.id]);
    expect(await readAll(account, 5, {})).toEqual([a2.id, b1.id, a1.id]);
  });

  it("gives an empty page for a domain of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    await addEntry(mine);
    const other = await addDomain(theirs);
    await addEntry(theirs, { domain: other });
    const foreign = await listSendersAs(db, caller(mine), { domainId: other.id });
    const missing = await listSendersAs(db, caller(mine), {
      domainId: "dom_doesnotexist000000000000",
    });
    expect(foreign).toEqual({ ok: true, senders: [], nextCursor: null });
    expect(foreign).toEqual(missing);
  });

  it("never gives an entry of another account, and a cursor does not reach into one", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEntry(mine, { at: "2026-12-21T09:00:00.000000Z" });
    const other = await addEntry(theirs, { at: "2026-12-22T09:00:00.000000Z" });
    expect(await readAll(mine, 10)).toEqual([own.id]);
    const result = await listSendersAs(db, caller(mine), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other.id),
    });
    expect(result.ok && result.senders.map((entry) => entry.id)).toEqual([own.id]);
    const text = JSON.stringify(await listSendersAs(db, caller(mine), {}));
    expect(text).not.toContain(other.email);
  });

  it("lets two accounts have the same domain name, and gives each only its own", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const name = `shared${++counter}.example.com`;
    const ownDomain = await db
      .insert(domains)
      .values({ accountId: mine, name, status: "verified" })
      .returning();
    const otherDomain = await db
      .insert(domains)
      .values({ accountId: theirs, name, status: "verified" })
      .returning();
    const own = await addEntry(mine, { domain: { id: ownDomain[0]?.id ?? "", name } });
    const other = await addEntry(theirs, { domain: { id: otherDomain[0]?.id ?? "", name } });
    expect(await readAll(mine, 10)).toEqual([own.id]);
    expect(await readAll(theirs, 10)).toEqual([other.id]);
  });

  it("refuses a key without the domains:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    await addEntry(account);
    for (const scopes of [["emails:read"], ["contacts:read"], []] as KeyCaller["scopes"][]) {
      expect(await listSendersAs(db, caller(account, scopes), {})).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before the limit and the cursor", async () => {
    const account = await makeAccount();
    const result = await listSendersAs(db, caller(account, []), { limit: 0, cursor: "x" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
    "refuses the limit %s with invalid_limit",
    async (limit) => {
      const account = await makeAccount();
      expect(await listSendersAs(db, caller(account), { limit })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit", field: "limit" },
      });
    },
  );

  it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
    const account = await makeAccount();
    expect(await listSendersAs(db, caller(account), { cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_cursor", field: "cursor" },
    });
  });

  it("refuses a cursor made for another list", async () => {
    const account = await makeAccount();
    const result = await listSendersAs(db, caller(account), {
      cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "ctc_abcdefghijklmnopqrstuvwx"),
    });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    await addEntry(account);
    await listSendersAs(db, caller(account), {});
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
