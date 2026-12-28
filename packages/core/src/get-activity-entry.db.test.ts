import { accounts, activityLogEntries, createDb, eq } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getActivityEntryAs } from "./read-activity.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE =
  "This API key cannot read the activity log. Use a key with the activity:read scope.";
const NOT_FOUND = {
  code: "activity_not_found",
  message: "No activity entry with this ID. Check the ID and try again.",
  field: "id",
};

describe("getActivityEntryAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Entry ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function makeEntry(
    accountId: string,
    values: Partial<typeof activityLogEntries.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(activityLogEntries)
      .values({
        accountId,
        actorType: "key",
        actorId: "key_example",
        action: "api_key.created",
        targetType: "api_key",
        targetId: "key_target",
        ...values,
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["activity:read"],
  ): KeyCaller => ({ kind: "key", accountId, keyId: "key_example", scopes });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives the entry with who, what, to what and when, and nothing else", async () => {
    const account = await makeAccount();
    const row = await makeEntry(account);
    const result = await getActivityEntryAs(db, caller(account), { entryId: row.id });
    expect(result).toEqual({
      ok: true,
      entry: {
        id: row.id,
        actorType: "key",
        actorId: "key_example",
        action: "api_key.created",
        targetType: "api_key",
        targetId: "key_target",
        createdAt: row.createdAt,
      },
    });
  });

  it("gives an entry of the system, with no actor ID and no target", async () => {
    const account = await makeAccount();
    const row = await makeEntry(account, {
      actorType: "system",
      actorId: null,
      action: "stream.paused.marketing",
      targetType: null,
      targetId: null,
    });
    const result = await getActivityEntryAs(db, caller(account), { entryId: row.id });
    expect(result).toMatchObject({
      ok: true,
      entry: { actorType: "system", actorId: null, targetType: null, targetId: null },
    });
  });

  it("gives the entry that was asked for, not another one of the account", async () => {
    const account = await makeAccount();
    const one = await makeEntry(account, { action: "first.action" });
    const two = await makeEntry(account, { action: "second.action" });
    const result = await getActivityEntryAs(db, caller(account), { entryId: two.id });
    expect(result.ok && result.entry.id).toBe(two.id);
    expect(result.ok && result.entry.action).toBe("second.action");
    expect(result.ok && result.entry.id).not.toBe(one.id);
  });

  it("answers activity_not_found for an entry of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirEntry = await makeEntry(theirs, { action: "their.secret.action" });
    const foreign = await getActivityEntryAs(db, caller(mine), { entryId: theirEntry.id });
    const missing = await getActivityEntryAs(db, caller(mine), {
      entryId: `act_${"A".repeat(24)}`,
    });
    expect(foreign).toEqual({ ok: false, error: NOT_FOUND });
    expect(missing).toEqual(foreign);
    expect(JSON.stringify(foreign)).not.toContain("their.secret.action");
  });

  it("answers activity_not_found for an ID of the wrong shape, without an error from the database", async () => {
    const account = await makeAccount();
    expect(await getActivityEntryAs(db, caller(account), { entryId: "nonsense" })).toEqual({
      ok: false,
      error: NOT_FOUND,
    });
  });

  it("refuses a key without the activity:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    const row = await makeEntry(account);
    for (const scopes of [
      ["emails:read"],
      ["keys:read"],
      ["domains:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await getActivityEntryAs(db, caller(account, scopes), { entryId: row.id })).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before it looks for the entry", async () => {
    const account = await makeAccount();
    const result = await getActivityEntryAs(db, caller(account, []), { entryId: "nonsense" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    const row = await makeEntry(account);
    const count = async () =>
      (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)))
        .length;
    const before = await count();
    await getActivityEntryAs(db, caller(account), { entryId: row.id });
    expect(await count()).toBe(before);
  });
});
