import {
  accounts,
  activityLogEntries,
  createDb,
  domains,
  eq,
  senderIdentities,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listSendersAs } from "./list-senders.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("listSendersAs with a time range", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Senders Time ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["domains:read"],
  });

  // Makes a verified domain for an account.
  async function addDomain(accountId: string) {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `sendertime${++counter}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return domain;
  }

  // Adds one sender. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addEntry(accountId: string, at: string, domain?: { id: string; name: string }) {
    const home = domain ?? (await addDomain(accountId));
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId: home.id,
        fromEmail: `hello${++counter}@${home.name}`,
        fromName: "Example Team",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    await db.execute(
      sql`update sender_identities set created_at = ${at}::timestamptz where id = ${sender.id}`,
    );
    return sender.id;
  }

  // Reads every page until the end, with the page size given, and gives the IDs in order.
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

  const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);

  it("filters by time: since is included and until is not", async () => {
    const account = await makeAccount();
    const d20 = await addEntry(account, "2026-12-20T09:00:00.000000Z");
    const d21 = await addEntry(account, "2026-12-21T09:00:00.000000Z");
    const d22 = await addEntry(account, "2026-12-22T09:00:00.000000Z");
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
      ids.push(await addEntry(account, `2026-12-${day}T09:00:00.000000Z`));
    }
    // since day 12, until day 16: days 12, 13, 14, 15, newest first.
    const expected = [ids[5], ids[4], ids[3], ids[2]];
    expect(await readAll(account, 1, { since: t(12), until: t(16) })).toEqual(expected);
    expect(await readAll(account, 3, { since: t(12), until: t(16) })).toEqual(expected);
  });

  it("works with the domain filter", async () => {
    const account = await makeAccount();
    const home = await addDomain(account);
    const elsewhere = await addDomain(account);
    await addEntry(account, "2026-12-21T09:00:00.000000Z", elsewhere);
    const wanted = await addEntry(account, "2026-12-21T10:00:00.000000Z", home);
    await addEntry(account, "2026-12-25T10:00:00.000000Z", home);
    expect(await readAll(account, 10, { domainId: home.id, since: t(20), until: t(23) })).toEqual([
      wanted,
    ]);
  });

  it("puts a sender one microsecond before or after the edge on the right side", async () => {
    const account = await makeAccount();
    const justBefore = await addEntry(account, "2026-12-22T08:59:59.999999Z");
    const justAfter = await addEntry(account, "2026-12-22T09:00:00.000001Z");
    expect(await readAll(account, 10, { until: t(22) })).toEqual([justBefore]);
    expect(await readAll(account, 10, { since: t(22) })).toEqual([justAfter]);
  });

  it("never gives a sender of another account inside the window", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEntry(mine, "2026-12-21T09:00:00.000000Z");
    await addEntry(theirs, "2026-12-21T09:30:00.000000Z");
    expect(await readAll(mine, 10, { since: t(20), until: t(23) })).toEqual([own]);
  });

  it("gives all senders when no time is sent", async () => {
    const account = await makeAccount();
    const one = await addEntry(account, "2026-01-01T09:00:00.000000Z");
    const two = await addEntry(account, "2026-12-31T09:00:00.000000Z");
    expect(await readAll(account, 10)).toEqual([two, one]);
  });
});
