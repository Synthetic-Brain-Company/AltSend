import { accounts, activityLogEntries, createDb, eq, suppressions } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getSuppressionAs } from "./list-suppressions.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read suppressions. Use a key with the contacts:read scope.";
const NOT_FOUND = {
  code: "suppression_not_found",
  message: "No suppression with this ID. Check the ID and try again.",
  field: "id",
};

describe("getSuppressionAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Suppression ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function addSuppression(
    accountId: string,
    reason: "unsubscribe" | "bounce" | "complaint" | "manual" = "bounce",
    scope: "all" | "marketing" = "all",
  ) {
    const email = `blocked-${tag}-${++counter}@example.org`;
    const [row] = await db
      .insert(suppressions)
      .values({ accountId, email, reason, scope })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return { id: row.id, email, createdAt: row.createdAt };
  }

  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["contacts:read"],
  ): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it.each([
    ["bounce", "all"],
    ["complaint", "all"],
    ["manual", "all"],
    ["unsubscribe", "marketing"],
  ] as const)(
    "gives the suppression for %s with scope %s, and nothing else",
    async (reason, scope) => {
      const account = await makeAccount();
      const row = await addSuppression(account, reason, scope);
      expect(await getSuppressionAs(db, caller(account), { suppressionId: row.id })).toEqual({
        ok: true,
        suppression: { id: row.id, email: row.email, reason, scope, createdAt: row.createdAt },
      });
    },
  );

  it("gives the suppression that was asked for, not another one of the account", async () => {
    const account = await makeAccount();
    const one = await addSuppression(account);
    const two = await addSuppression(account);
    const result = await getSuppressionAs(db, caller(account), { suppressionId: two.id });
    expect(result.ok && result.suppression.id).toBe(two.id);
    expect(result.ok && result.suppression.email).toBe(two.email);
    expect(result.ok && result.suppression.email).not.toBe(one.email);
  });

  it("answers suppression_not_found for a suppression of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirRow = await addSuppression(theirs);
    const foreign = await getSuppressionAs(db, caller(mine), { suppressionId: theirRow.id });
    const missing = await getSuppressionAs(db, caller(mine), {
      suppressionId: `sup_${"A".repeat(24)}`,
    });
    expect(foreign).toEqual({ ok: false, error: NOT_FOUND });
    expect(missing).toEqual(foreign);
    expect(JSON.stringify(foreign)).not.toContain(theirRow.email);
  });

  it("answers suppression_not_found for an ID of the wrong shape, without an error from the database", async () => {
    const account = await makeAccount();
    expect(await getSuppressionAs(db, caller(account), { suppressionId: "nonsense" })).toEqual({
      ok: false,
      error: NOT_FOUND,
    });
  });

  it("refuses a key without the contacts:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    const row = await addSuppression(account);
    for (const scopes of [
      ["emails:read"],
      ["domains:read"],
      ["contacts:write"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(
        await getSuppressionAs(db, caller(account, scopes), { suppressionId: row.id }),
      ).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before it looks for the suppression", async () => {
    const account = await makeAccount();
    const result = await getSuppressionAs(db, caller(account, []), { suppressionId: "nonsense" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    const row = await addSuppression(account);
    await getSuppressionAs(db, caller(account), { suppressionId: row.id });
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
