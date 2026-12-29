import { accounts, activityLogEntries, createDb, eq, streamPauses } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getPauseAs } from "./list-pauses.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const LIFTED = new Date("2026-12-02T00:00:00.000Z");
const MESSAGE = "This API key cannot read emails. Use a key with the emails:read scope.";
const NOT_FOUND = {
  code: "pause_not_found",
  message: "No pause with this ID. Check the ID and try again.",
  field: "id",
};

describe("getPauseAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Pause Read ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  // The database allows one active pause for each stream of an account, so a test pause is lifted
  // unless the test says it is active.
  async function addPause(
    accountId: string,
    options: {
      stream?: "transactional" | "marketing";
      reason?: "bounce_rate" | "complaint_rate" | "ses_block";
      active?: boolean;
    } = {},
  ) {
    const [row] = await db
      .insert(streamPauses)
      .values({
        accountId,
        stream: options.stream ?? "marketing",
        reason: options.reason ?? "bounce_rate",
        ...(options.active === true ? {} : { liftedAt: LIFTED }),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  const caller = (accountId: string, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an active pause with its stream, reason and time, and no lift time", async () => {
    const account = await makeAccount();
    const row = await addPause(account, {
      stream: "transactional",
      reason: "ses_block",
      active: true,
    });
    const result = await getPauseAs(db, caller(account), { pauseId: row.id });
    expect(result).toEqual({
      ok: true,
      pause: {
        id: row.id,
        stream: "transactional",
        reason: "ses_block",
        pausedAt: row.createdAt,
        liftedAt: null,
      },
    });
  });

  it("gives a lifted pause with the time it was lifted", async () => {
    const account = await makeAccount();
    const row = await addPause(account, { reason: "complaint_rate" });
    const result = await getPauseAs(db, caller(account), { pauseId: row.id });
    expect(result).toMatchObject({
      ok: true,
      pause: { reason: "complaint_rate", liftedAt: LIFTED },
    });
  });

  it("gives the pause that was asked for, not another one of the account", async () => {
    const account = await makeAccount();
    const one = await addPause(account, { reason: "bounce_rate" });
    const two = await addPause(account, { reason: "complaint_rate" });
    const result = await getPauseAs(db, caller(account), { pauseId: two.id });
    expect(result.ok && result.pause.id).toBe(two.id);
    expect(result.ok && result.pause.reason).toBe("complaint_rate");
    expect(result.ok && result.pause.id).not.toBe(one.id);
  });

  it("answers pause_not_found for a pause of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirPause = await addPause(theirs, { active: true });
    const foreign = await getPauseAs(db, caller(mine), { pauseId: theirPause.id });
    const missing = await getPauseAs(db, caller(mine), { pauseId: `pau_${"A".repeat(24)}` });
    expect(foreign).toEqual({ ok: false, error: NOT_FOUND });
    expect(missing).toEqual(foreign);
  });

  it("answers pause_not_found for an ID of the wrong shape, without an error from the database", async () => {
    const account = await makeAccount();
    expect(await getPauseAs(db, caller(account), { pauseId: "nonsense" })).toEqual({
      ok: false,
      error: NOT_FOUND,
    });
  });

  it("refuses a key without the emails:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    const row = await addPause(account);
    for (const scopes of [
      ["emails:send"],
      ["activity:read"],
      ["keys:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await getPauseAs(db, caller(account, scopes), { pauseId: row.id })).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before it looks for the pause", async () => {
    const account = await makeAccount();
    const result = await getPauseAs(db, caller(account, []), { pauseId: "nonsense" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    const row = await addPause(account);
    const count = async () =>
      (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)))
        .length;
    const before = await count();
    await getPauseAs(db, caller(account), { pauseId: row.id });
    expect(await count()).toBe(before);
  });
});
