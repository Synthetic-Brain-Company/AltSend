import { accounts, activityLogEntries, createDb, eq, sql, streamPauses } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listPausesAs } from "./list-pauses.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("listPausesAs by lift time", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Pauses Lift ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["emails:read"],
  });

  // Adds one pause that began at `at` and was lifted at `lifted` (or is still on when `lifted` is
  // null). Both times are given to the microsecond, as Postgres text.
  async function addEntry(
    accountId: string,
    at: string,
    lifted: string | null,
    stream: "transactional" | "marketing" = "marketing",
  ) {
    const [pause] = await db
      .insert(streamPauses)
      .values({ accountId, stream, reason: "bounce_rate" })
      .returning();
    if (!pause) throw new Error("Setup failed.");
    await db.execute(
      sql`update stream_pauses set created_at = ${at}::timestamptz where id = ${pause.id}`,
    );
    if (lifted !== null) {
      await db.execute(
        sql`update stream_pauses set lifted_at = ${lifted}::timestamptz where id = ${pause.id}`,
      );
    }
    return pause.id;
  }

  // Reads every page until the end, with the page size given, and gives the IDs in order.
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
      ids.push(...result.pauses.map((entry) => entry.id));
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

  const t = (day: number) => new Date(`2026-12-${String(day).padStart(2, "0")}T09:00:00.000Z`);

  // Three pauses on three streams' worth of days. They began on the 10th, 11th and 12th, and were
  // lifted on the 20th, 22nd and 21st. So the order by start differs from the order by lift.
  async function setUp() {
    const account = await makeAccount();
    const p10 = await addEntry(
      account,
      "2026-12-10T09:00:00.000000Z",
      "2026-12-20T09:00:00.000000Z",
    );
    const p11 = await addEntry(
      account,
      "2026-12-11T09:00:00.000000Z",
      "2026-12-22T09:00:00.000000Z",
    );
    const p12 = await addEntry(
      account,
      "2026-12-12T09:00:00.000000Z",
      "2026-12-21T09:00:00.000000Z",
    );
    return { account, p10, p11, p12 };
  }

  it("filters by lift time: liftedSince is included and liftedUntil is not", async () => {
    const { account, p10, p11, p12 } = await setUp();
    expect(await readAll(account, 10, { liftedSince: t(21) })).toEqual([p12, p11]);
    expect(await readAll(account, 10, { liftedUntil: t(22) })).toEqual([p12, p10]);
    expect(await readAll(account, 10, { liftedSince: t(21), liftedUntil: t(22) })).toEqual([p12]);
  });

  it("uses the lift time, not the time the pause began", async () => {
    const { account, p10 } = await setUp();
    // The pauses began on the 10th to the 12th. A window on the 20th finds only the one that was
    // lifted then, and a window on the 10th to the 12th finds nothing.
    expect(await readAll(account, 10, { liftedSince: t(20), liftedUntil: t(21) })).toEqual([p10]);
    expect(await readAll(account, 10, { liftedSince: t(10), liftedUntil: t(13) })).toEqual([]);
  });

  it("never gives a pause that is still on when a lift time is sent", async () => {
    const account = await makeAccount();
    const lifted = await addEntry(
      account,
      "2026-12-10T09:00:00.000000Z",
      "2026-12-20T09:00:00.000000Z",
    );
    await addEntry(account, "2026-12-11T09:00:00.000000Z", null, "transactional");
    expect(await readAll(account, 10)).toHaveLength(2);
    expect(await readAll(account, 10, { liftedSince: t(1) })).toEqual([lifted]);
    expect(await readAll(account, 10, { liftedUntil: t(31) })).toEqual([lifted]);
  });

  it("gives an empty page for a window where liftedSince is after liftedUntil", async () => {
    const { account } = await setUp();
    expect(await readAll(account, 10, { liftedSince: t(22), liftedUntil: t(21) })).toEqual([]);
  });

  it("gives no pause when status is active and a lift time is sent", async () => {
    const account = await makeAccount();
    await addEntry(account, "2026-12-10T09:00:00.000000Z", null);
    expect(await readAll(account, 10, { status: "active", liftedSince: t(1) })).toEqual([]);
  });

  it("gives the same list in the same order across pages", async () => {
    const account = await makeAccount();
    const ids: string[] = [];
    for (let day = 10; day <= 15; day++) {
      ids.push(
        await addEntry(
          account,
          `2026-12-${day}T09:00:00.000000Z`,
          `2026-12-2${day - 10}T09:00:00.000000Z`,
        ),
      );
    }
    const expected = [...ids].reverse();
    expect(await readAll(account, 1, { liftedSince: t(20) })).toEqual(expected);
    expect(await readAll(account, 4, { liftedSince: t(20) })).toEqual(expected);
  });

  it("works with the stream, the start time window and the lift time window", async () => {
    const account = await makeAccount();
    const wanted = await addEntry(
      account,
      "2026-12-11T09:00:00.000000Z",
      "2026-12-21T09:00:00.000000Z",
    );
    await addEntry(
      account,
      "2026-12-11T10:00:00.000000Z",
      "2026-12-21T10:00:00.000000Z",
      "transactional",
    );
    await addEntry(account, "2026-12-15T09:00:00.000000Z", "2026-12-21T11:00:00.000000Z");
    await addEntry(account, "2026-12-11T11:00:00.000000Z", "2026-12-26T09:00:00.000000Z");
    expect(
      await readAll(account, 10, {
        stream: "marketing",
        since: t(10),
        until: t(13),
        liftedSince: t(20),
        liftedUntil: t(23),
      }),
    ).toEqual([wanted]);
  });

  it("never gives a pause of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEntry(mine, "2026-12-10T09:00:00.000000Z", "2026-12-21T09:00:00.000000Z");
    await addEntry(theirs, "2026-12-10T09:30:00.000000Z", "2026-12-21T09:30:00.000000Z");
    expect(await readAll(mine, 10, { liftedSince: t(20), liftedUntil: t(22) })).toEqual([own]);
  });

  it("takes times with milliseconds", async () => {
    const account = await makeAccount();
    const own = await addEntry(
      account,
      "2026-12-10T09:00:00.000000Z",
      "2026-12-21T09:00:00.500000Z",
    );
    expect(
      await readAll(account, 10, {
        liftedSince: new Date("2026-12-21T09:00:00.500Z"),
        liftedUntil: new Date("2026-12-21T09:00:00.501Z"),
      }),
    ).toEqual([own]);
    expect(
      await readAll(account, 10, { liftedUntil: new Date("2026-12-21T09:00:00.500Z") }),
    ).toEqual([]);
  });

  it("still checks the scope when a lift time is sent", async () => {
    const account = await makeAccount();
    const result = await listPausesAs(
      db,
      { ...caller(account), scopes: ["contacts:read"] },
      { liftedSince: t(1) },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });
});
