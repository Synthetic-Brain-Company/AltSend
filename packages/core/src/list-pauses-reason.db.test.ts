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

const LIFTED = new Date("2026-12-30T09:00:00Z");
type Reason = "bounce_rate" | "complaint_rate" | "ses_block";

describe("listPausesAs by reason", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Pauses Reason ${++counter}` })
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

  // Adds one pause. A stream may have only one active pause, so every pause here is lifted unless
  // `active` is set. `at` sets the time it was made, to the microsecond, as Postgres text.
  async function addEntry(
    accountId: string,
    at: string,
    reason: Reason,
    options: { stream?: "transactional" | "marketing"; active?: boolean } = {},
  ) {
    const [pause] = await db
      .insert(streamPauses)
      .values({
        accountId,
        stream: options.stream ?? "marketing",
        reason,
        ...(options.active === true ? {} : { liftedAt: LIFTED }),
      })
      .returning();
    if (!pause) throw new Error("Setup failed.");
    await db.execute(
      sql`update stream_pauses set created_at = ${at}::timestamptz where id = ${pause.id}`,
    );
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

  const t = (day: number) => new Date(`2026-12-${day}T09:00:00.000Z`);

  it("gives only the pauses with that reason, newest first", async () => {
    const account = await makeAccount();
    const bounce1 = await addEntry(account, "2026-12-20T09:00:00.000000Z", "bounce_rate");
    await addEntry(account, "2026-12-21T09:00:00.000000Z", "complaint_rate");
    const bounce2 = await addEntry(account, "2026-12-22T09:00:00.000000Z", "bounce_rate");
    await addEntry(account, "2026-12-23T09:00:00.000000Z", "ses_block");
    expect(await readAll(account, 10, { reason: "bounce_rate" })).toEqual([bounce2, bounce1]);
    expect(await readAll(account, 10, { reason: "complaint_rate" })).toHaveLength(1);
    expect(await readAll(account, 10, { reason: "ses_block" })).toHaveLength(1);
  });

  it("gives the same list in the same order across pages", async () => {
    const account = await makeAccount();
    const ids: string[] = [];
    for (let day = 10; day <= 15; day++) {
      ids.push(await addEntry(account, `2026-12-${day}T09:00:00.000000Z`, "bounce_rate"));
      await addEntry(account, `2026-12-${day}T10:00:00.000000Z`, "complaint_rate");
    }
    const expected = [...ids].reverse();
    expect(await readAll(account, 1, { reason: "bounce_rate" })).toEqual(expected);
    expect(await readAll(account, 4, { reason: "bounce_rate" })).toEqual(expected);
  });

  it("works with the stream, status and time filters", async () => {
    const account = await makeAccount();
    await addEntry(account, "2026-12-21T09:00:00.000000Z", "bounce_rate", {
      stream: "transactional",
    });
    const wanted = await addEntry(account, "2026-12-21T10:00:00.000000Z", "bounce_rate");
    await addEntry(account, "2026-12-25T10:00:00.000000Z", "bounce_rate");
    await addEntry(account, "2026-12-21T11:00:00.000000Z", "complaint_rate");
    const active = await addEntry(account, "2026-12-26T09:00:00.000000Z", "ses_block", {
      active: true,
    });
    expect(
      await readAll(account, 10, {
        reason: "bounce_rate",
        stream: "marketing",
        status: "lifted",
        since: t(20),
        until: t(23),
      }),
    ).toEqual([wanted]);
    expect(await readAll(account, 10, { reason: "ses_block", status: "active" })).toEqual([active]);
    expect(await readAll(account, 10, { reason: "ses_block", status: "lifted" })).toEqual([]);
  });

  it("gives an empty page for a reason that no pause has", async () => {
    const account = await makeAccount();
    await addEntry(account, "2026-12-20T09:00:00.000000Z", "bounce_rate");
    expect(await readAll(account, 10, { reason: "ses_block" })).toEqual([]);
  });

  it("never gives a pause of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const own = await addEntry(mine, "2026-12-21T09:00:00.000000Z", "ses_block");
    await addEntry(theirs, "2026-12-21T09:30:00.000000Z", "ses_block");
    expect(await readAll(mine, 10, { reason: "ses_block" })).toEqual([own]);
  });

  it("gives all pauses when no reason is sent", async () => {
    const account = await makeAccount();
    const one = await addEntry(account, "2026-01-01T09:00:00.000000Z", "bounce_rate");
    const two = await addEntry(account, "2026-12-31T09:00:00.000000Z", "ses_block");
    expect(await readAll(account, 10)).toEqual([two, one]);
  });

  it("still checks the scope when a reason is sent", async () => {
    const account = await makeAccount();
    const result = await listPausesAs(
      db,
      { ...caller(account), scopes: ["contacts:read"] },
      { reason: "ses_block" },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });
});
