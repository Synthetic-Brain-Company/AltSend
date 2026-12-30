import { accounts, activityLogEntries, apiKeys, createDb, eq } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { createApiKey, type KeyCaller, revokeApiKey } from "./api-keys.js";
import { getKeyAs } from "./list-keys.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read API keys. Use a key with the keys:read scope.";
const NOT_FOUND = {
  code: "key_not_found",
  message: "No API key with this ID. Check the ID and try again.",
  field: "id",
};

describe("getKeyAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Key ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  // Makes a key with the real function, so the hash and the last 4 characters are real.
  async function makeKey(accountId: string, name = "Example key", scopes = ["emails:read"]) {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name,
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  }

  const caller = (accountId: string, scopes: KeyCaller["scopes"] = ["keys:read"]): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives the key with its name, last 4 characters, scopes and times, and nothing else", async () => {
    const account = await makeAccount();
    const key = await makeKey(account, "Send only", ["emails:send", "emails:read"]);
    const result = await getKeyAs(db, caller(account), { keyId: key.id });
    expect(result).toEqual({
      ok: true,
      key: {
        id: key.id,
        name: "Send only",
        last4: key.secret.slice(-4),
        scopes: ["emails:send", "emails:read"],
        createdAt: expect.any(Date),
        revokedAt: null,
        pausedAt: null,
        approvalMode: "pending_approval",
        dailyWriteLimit: null,
        expiresAt: null,
      },
    });
  });

  it("never gives the hash of the key, and never gives a secret", async () => {
    const account = await makeAccount();
    const key = await makeKey(account);
    const [stored] = await db.select().from(apiKeys).where(eq(apiKeys.id, key.id));
    if (!stored) throw new Error("Setup failed.");
    const text = JSON.stringify(await getKeyAs(db, caller(account), { keyId: key.id }));
    expect(text).not.toContain(stored.keyHash);
    expect(text).not.toContain(key.secret);
    expect(text).not.toContain(key.secret.slice(3));
    expect(text).not.toMatch(/hash/i);
  });

  it("gives a revoked key with the time it was revoked", async () => {
    const account = await makeAccount();
    const key = await makeKey(account);
    await revokeApiKey(db, { accountId: account, actor: { type: "system" }, keyId: key.id });
    const result = await getKeyAs(db, caller(account), { keyId: key.id });
    expect(result.ok && result.key.revokedAt).toEqual(expect.any(Date));
  });

  it("gives the key that was asked for, not another key of the account", async () => {
    const account = await makeAccount();
    const one = await makeKey(account, "First");
    const two = await makeKey(account, "Second");
    const result = await getKeyAs(db, caller(account), { keyId: two.id });
    expect(result.ok && result.key.id).toBe(two.id);
    expect(result.ok && result.key.name).toBe("Second");
    expect(result.ok && result.key.id).not.toBe(one.id);
  });

  it("answers key_not_found for a key of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirKey = await makeKey(theirs, "Their secret name");
    const foreign = await getKeyAs(db, caller(mine), { keyId: theirKey.id });
    const missing = await getKeyAs(db, caller(mine), { keyId: `key_${"A".repeat(24)}` });
    expect(foreign).toEqual({ ok: false, error: NOT_FOUND });
    expect(missing).toEqual(foreign);
    expect(JSON.stringify(foreign)).not.toContain("Their secret name");
  });

  it("answers key_not_found for an ID of the wrong shape, without an error from the database", async () => {
    const account = await makeAccount();
    expect(await getKeyAs(db, caller(account), { keyId: "nonsense" })).toEqual({
      ok: false,
      error: NOT_FOUND,
    });
  });

  it("refuses a key without the keys:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    const key = await makeKey(account);
    for (const scopes of [
      ["emails:read"],
      ["activity:read"],
      ["domains:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await getKeyAs(db, caller(account, scopes), { keyId: key.id })).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before it looks for the key", async () => {
    const account = await makeAccount();
    const result = await getKeyAs(db, caller(account, []), { keyId: "nonsense" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it("writes nothing to the activity log, other than what making the key wrote", async () => {
    const account = await makeAccount();
    const key = await makeKey(account);
    const before = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, account));
    await getKeyAs(db, caller(account), { keyId: key.id });
    const after = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, account));
    expect(after).toHaveLength(before.length);
  });
});
