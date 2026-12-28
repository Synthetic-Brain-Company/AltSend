import { accounts, activityLogEntries, createDb, type Db, domains, eq, sql } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { DEFAULT_PAGE_SIZE, encodeCursor, MAX_PAGE_SIZE } from "./cursor.js";
import { getDomainAs, listDomainsAs } from "./read-domains.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Status = "pending" | "verified" | "failed";

describe("reading domains", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Domains ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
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

  // Adds one domain. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addDomain(
    accountId: string,
    options: { at?: string; status?: Status; id?: string; name?: string } = {},
  ) {
    const name = options.name ?? `site${++counter}.example.com`;
    const [domain] = await db
      .insert(domains)
      .values({
        ...(options.id === undefined ? {} : { id: options.id }),
        accountId,
        name,
        status: options.status ?? "pending",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update domains set created_at = ${options.at}::timestamptz where id = ${domain.id}`,
      );
    }
    return { id: domain.id, name };
  }

  async function readAll(accountId: string, limit: number, extra: object = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 50; pages++) {
      const result = await listDomainsAs(db, caller(accountId), {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...extra,
      });
      if (!result.ok) throw new Error(`The page failed: ${result.error.code}`);
      ids.push(...result.domains.map((domain) => domain.id));
      if (result.nextCursor === null) return ids;
      cursor = result.nextCursor;
    }
    throw new Error("The list did not end.");
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("listDomainsAs", () => {
    it("gives an empty page and no cursor for an account with no domain", async () => {
      const account = await makeAccount();
      expect(await listDomainsAs(db, caller(account), {})).toEqual({
        ok: true,
        domains: [],
        nextCursor: null,
      });
    });

    it("gives each domain with its name, status and time, and nothing else", async () => {
      const account = await makeAccount();
      const domain = await addDomain(account, { status: "verified" });
      expect(await listDomainsAs(db, caller(account), {})).toEqual({
        ok: true,
        domains: [
          { id: domain.id, name: domain.name, status: "verified", createdAt: expect.any(Date) },
        ],
        nextCursor: null,
      });
    });

    it("gives the newest domain first", async () => {
      const account = await makeAccount();
      const old = await addDomain(account, { at: "2026-12-20T09:00:00.000000Z" });
      const newer = await addDomain(account, { at: "2026-12-22T09:00:00.000000Z" });
      const middle = await addDomain(account, { at: "2026-12-21T09:00:00.000000Z" });
      const result = await listDomainsAs(db, caller(account), {});
      expect(result.ok && result.domains.map((domain) => domain.id)).toEqual([
        newer.id,
        middle.id,
        old.id,
      ]);
    });

    it("walks every domain once, in order, across pages of different sizes", async () => {
      const account = await makeAccount();
      const made: string[] = [];
      for (let day = 1; day <= 7; day++) {
        made.push((await addDomain(account, { at: `2026-12-0${day}T09:00:00.000000Z` })).id);
      }
      for (const limit of [1, 2, 3, 7, 8, 100]) {
        expect(await readAll(account, limit)).toEqual([...made].reverse());
      }
    });

    it("does not skip or repeat domains inside the same millisecond", async () => {
      const account = await makeAccount();
      const a = await addDomain(account, { at: "2026-12-22T09:00:00.123100Z" });
      const b = await addDomain(account, { at: "2026-12-22T09:00:00.123456Z" });
      const c = await addDomain(account, { at: "2026-12-22T09:00:00.123999Z" });
      expect(await readAll(account, 1)).toEqual([c.id, b.id, a.id]);
    });

    it("does not skip or repeat domains at the very same moment, and breaks the tie by ID", async () => {
      const account = await makeAccount();
      // The IDs are chosen, and made in a different order than their sort order, so the order
      // that Postgres stores the rows in is not the order that we must give them in.
      const idOf = (suffix: string) => `dom_${"A".repeat(23)}${suffix}`;
      for (const suffix of ["c", "a", "e", "b", "d"]) {
        await addDomain(account, { id: idOf(suffix), at: "2026-12-22T09:00:00.500000Z" });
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
          const result = await listDomainsAs(tx as unknown as Db, caller(account), {
            limit: 2,
            ...(cursor === undefined ? {} : { cursor }),
          });
          if (!result.ok) throw new Error("The page failed.");
          ids.push(...result.domains.map((domain) => domain.id));
          if (result.nextCursor === null) break;
          cursor = result.nextCursor;
        }
        expect(ids).toEqual(expected);
      });
    });

    it("says there is a next page only when there is one", async () => {
      const account = await makeAccount();
      await addDomain(account);
      await addDomain(account);
      const exact = await listDomainsAs(db, caller(account), { limit: 2 });
      const short = await listDomainsAs(db, caller(account), { limit: 1 });
      expect(exact.ok && exact.nextCursor).toBeNull();
      expect(short.ok && typeof short.nextCursor).toBe("string");
    });

    it("gives a page of the default size when the limit is not given", async () => {
      const account = await makeAccount();
      for (let i = 0; i < DEFAULT_PAGE_SIZE + 2; i++) await addDomain(account);
      const result = await listDomainsAs(db, caller(account), {});
      expect(result.ok && result.domains).toHaveLength(DEFAULT_PAGE_SIZE);
      expect(result.ok && result.nextCursor).not.toBeNull();
    });

    it("filters by status, and the filter works with the cursor", async () => {
      const account = await makeAccount();
      const v1 = await addDomain(account, {
        status: "verified",
        at: "2026-12-20T09:00:00.000000Z",
      });
      const p1 = await addDomain(account, { status: "pending", at: "2026-12-21T09:00:00.000000Z" });
      const v2 = await addDomain(account, {
        status: "verified",
        at: "2026-12-22T09:00:00.000000Z",
      });
      const f1 = await addDomain(account, { status: "failed", at: "2026-12-23T09:00:00.000000Z" });
      expect(await readAll(account, 1, { status: "verified" })).toEqual([v2.id, v1.id]);
      expect(await readAll(account, 5, { status: "pending" })).toEqual([p1.id]);
      expect(await readAll(account, 5, { status: "failed" })).toEqual([f1.id]);
    });

    it("never gives a domain of another account, and a cursor does not reach into one", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const own = await addDomain(mine, { at: "2026-12-21T09:00:00.000000Z" });
      const other = await addDomain(theirs, { at: "2026-12-22T09:00:00.000000Z" });
      expect(await readAll(mine, 10)).toEqual([own.id]);
      const result = await listDomainsAs(db, caller(mine), {
        cursor: encodeCursor("2026-12-22T09:00:00.000000Z", other.id),
      });
      expect(result.ok && result.domains.map((domain) => domain.id)).toEqual([own.id]);
    });

    it("lets two accounts have the same domain name, and gives each only its own", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const name = `shared${++counter}.example.com`;
      const own = await addDomain(mine, { name });
      const other = await addDomain(theirs, { name });
      expect(await readAll(mine, 10)).toEqual([own.id]);
      expect(await readAll(theirs, 10)).toEqual([other.id]);
    });

    it("refuses a key without the domains:read scope, and reads nothing", async () => {
      const account = await makeAccount();
      await addDomain(account);
      const message = "This API key cannot read domains. Use a key with the domains:read scope.";
      for (const scopes of [["emails:read"], ["contacts:read"], []] as KeyCaller["scopes"][]) {
        expect(await listDomainsAs(db, caller(account, scopes), {})).toEqual({
          ok: false,
          error: { code: "missing_scope", message },
        });
      }
    });

    it("checks the scope before the limit and the cursor", async () => {
      const account = await makeAccount();
      const result = await listDomainsAs(db, caller(account, []), { limit: 0, cursor: "x" });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it.each([0, -1, MAX_PAGE_SIZE + 1, 2.5, Number.NaN])(
      "refuses the limit %s with invalid_limit",
      async (limit) => {
        const account = await makeAccount();
        expect(await listDomainsAs(db, caller(account), { limit })).toMatchObject({
          ok: false,
          error: { code: "invalid_limit", field: "limit" },
        });
      },
    );

    it.each(["", "abc", "!!!"])("refuses the cursor %j with invalid_cursor", async (cursor) => {
      const account = await makeAccount();
      expect(await listDomainsAs(db, caller(account), { cursor })).toMatchObject({
        ok: false,
        error: { code: "invalid_cursor", field: "cursor" },
      });
    });

    it("refuses a cursor made for another list", async () => {
      const account = await makeAccount();
      const result = await listDomainsAs(db, caller(account), {
        cursor: encodeCursor("2026-12-22T09:00:00.000000Z", "ctc_abcdefghijklmnopqrstuvwx"),
      });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_cursor" } });
    });

    it("writes nothing to the activity log", async () => {
      const account = await makeAccount();
      await addDomain(account);
      await listDomainsAs(db, caller(account), {});
      expect(
        await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
      ).toEqual([]);
    });
  });

  describe("getDomainAs", () => {
    it("gives one domain by its ID, with its name, status and time", async () => {
      const account = await makeAccount();
      const domain = await addDomain(account, { status: "failed" });
      expect(await getDomainAs(db, caller(account), { domainId: domain.id })).toEqual({
        ok: true,
        domain: { id: domain.id, name: domain.name, status: "failed", createdAt: expect.any(Date) },
      });
    });

    it("gives each status as it is stored", async () => {
      const account = await makeAccount();
      for (const status of ["pending", "verified", "failed"] as const) {
        const domain = await addDomain(account, { status });
        const result = await getDomainAs(db, caller(account), { domainId: domain.id });
        expect(result.ok && result.domain.status).toBe(status);
      }
    });

    it("gives domain_not_found for an ID that does not exist", async () => {
      const account = await makeAccount();
      expect(
        await getDomainAs(db, caller(account), { domainId: "dom_doesnotexist000000000000" }),
      ).toEqual({
        ok: false,
        error: {
          code: "domain_not_found",
          message: "No domain with this ID. Check the ID and try again.",
          field: "id",
        },
      });
    });

    it("gives the same answer for a domain of another account as for one that does not exist", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const other = await addDomain(theirs);
      const answer = await getDomainAs(db, caller(mine), { domainId: other.id });
      const missing = await getDomainAs(db, caller(mine), {
        domainId: "dom_doesnotexist000000000000",
      });
      expect(answer).toEqual(missing);
      expect(answer.ok).toBe(false);
      expect(JSON.stringify(answer)).not.toContain(other.name);
    });

    it("refuses a key without the domains:read scope, even for an ID that exists", async () => {
      const account = await makeAccount();
      const domain = await addDomain(account);
      expect(
        await getDomainAs(db, caller(account, ["emails:read"]), { domainId: domain.id }),
      ).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot read domains. Use a key with the domains:read scope.",
        },
      });
    });

    it("writes nothing to the activity log", async () => {
      const account = await makeAccount();
      const domain = await addDomain(account);
      await getDomainAs(db, caller(account), { domainId: domain.id });
      expect(
        await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
      ).toEqual([]);
    });
  });
});
