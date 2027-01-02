import { accounts, activityLogEntries, apiKeys, createDb, eq, inArray } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { createKeyAs } from "./key-control.js";

// A repeat of "make a key" with the same Idempotency-Key makes no second key and no second secret
// (D-155). Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("making a key with an Idempotency-Key (D-155)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 8);

  async function setup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Key Idempotency ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const scopes: ApiKeyScope[] = ["keys:write", "keys:read", "emails:read"];
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "system" },
      name: "Example maker",
      scopes,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { accountId: account.id, caller: auth.caller as KeyCaller };
  }

  const keysOf = (accountId: string) =>
    db.select().from(apiKeys).where(eq(apiKeys.accountId, accountId));
  const newKey = (name: string, idempotencyKey?: string) => ({
    name,
    scopes: ["emails:read"],
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });

  afterAll(async () => {
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("makes a key the first time, and saves the Idempotency-Key with it", async () => {
    const { accountId, caller } = await setup();
    const made = await createKeyAs(db, caller, newKey("First", `k-${run}-1`));
    expect(made.ok).toBe(true);
    const rows = await keysOf(accountId);
    expect(rows.filter((row) => row.idempotencyKey === `k-${run}-1`)).toHaveLength(1);
  });

  it("refuses a repeat with 409 key_already_created, names the first key, and shows no secret", async () => {
    const { accountId, caller } = await setup();
    const first = await createKeyAs(db, caller, newKey("First", `k-${run}-2`));
    if (!first.ok) throw new Error("Setup failed.");
    const before = await keysOf(accountId);
    const logBefore = (
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId))
    ).length;
    const again = await createKeyAs(db, caller, newKey("First", `k-${run}-2`));
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.error.code).toBe("key_already_created");
    expect(again.error.field).toBe("Idempotency-Key");
    expect(again.error.message).toContain(first.key.id);
    expect(again.error.message).not.toContain(first.key.secret);
    expect(JSON.stringify(again)).not.toContain("sk_");
    // No second key, and nothing in the log.
    expect(await keysOf(accountId)).toHaveLength(before.length);
    const logAfter = (
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId))
    ).length;
    expect(logAfter).toBe(logBefore);
  });

  it("refuses a repeat with other fields too, because the secret cannot be given again", async () => {
    const { accountId, caller } = await setup();
    await createKeyAs(db, caller, newKey("One", `k-${run}-3`));
    const changed = await createKeyAs(db, caller, {
      name: "Two",
      scopes: ["keys:read"],
      idempotencyKey: `k-${run}-3`,
    });
    expect(changed).toMatchObject({ ok: false, error: { code: "key_already_created" } });
    expect((await keysOf(accountId)).filter((row) => row.name === "Two")).toHaveLength(0);
  });

  it("makes two keys for two different Idempotency-Keys, and for no key at all, as before", async () => {
    const { accountId, caller } = await setup();
    const a = await createKeyAs(db, caller, newKey("A", `k-${run}-4a`));
    const b = await createKeyAs(db, caller, newKey("B", `k-${run}-4b`));
    const c = await createKeyAs(db, caller, newKey("C"));
    const d = await createKeyAs(db, caller, newKey("D"));
    for (const made of [a, b, c, d]) expect(made.ok).toBe(true);
    // The maker and four new keys.
    expect(await keysOf(accountId)).toHaveLength(5);
  });

  it("keeps the Idempotency-Key inside one account: another account makes its own key", async () => {
    const one = await setup();
    const two = await setup();
    const first = await createKeyAs(db, one.caller, newKey("One", `k-${run}-5`));
    const other = await createKeyAs(db, two.caller, newKey("Two", `k-${run}-5`));
    expect(first.ok).toBe(true);
    expect(other.ok).toBe(true);
  });

  it("does not name a key of another account in the refusal", async () => {
    const one = await setup();
    const two = await setup();
    const first = await createKeyAs(db, one.caller, newKey("One", `k-${run}-6`));
    if (!first.ok) throw new Error("Setup failed.");
    const other = await createKeyAs(db, two.caller, newKey("Two", `k-${run}-6`));
    expect(other.ok).toBe(true);
    const again = await createKeyAs(db, two.caller, newKey("Two", `k-${run}-6`));
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.message).not.toContain(first.key.id);
  });

  it("makes exactly one key when calls with the same Idempotency-Key come at the same moment", async () => {
    const { accountId, caller } = await setup();
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) => createKeyAs(db, caller, newKey(`Race ${n}`, `k-${run}-7`))),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    for (const result of results.filter((item) => !item.ok)) {
      expect(result).toMatchObject({ ok: false, error: { code: "key_already_created" } });
    }
    expect(
      (await keysOf(accountId)).filter((row) => row.idempotencyKey === `k-${run}-7`),
    ).toHaveLength(1);
  });

  it("does not use up the Idempotency-Key when the new key is refused", async () => {
    const { caller } = await setup();
    const bad = await createKeyAs(db, caller, {
      name: "",
      scopes: ["emails:read"],
      idempotencyKey: `k-${run}-8`,
    });
    expect(bad).toMatchObject({ ok: false, error: { code: "invalid_key_name" } });
    const good = await createKeyAs(db, caller, newKey("Good", `k-${run}-8`));
    expect(good.ok).toBe(true);
  });

  it("still never gives keys:write, with or without an Idempotency-Key", async () => {
    const { caller } = await setup();
    const made = await createKeyAs(db, caller, {
      name: "Strong",
      scopes: ["keys:write"],
      idempotencyKey: `k-${run}-9`,
    });
    expect(made).toMatchObject({ ok: false, error: { code: "invalid_scopes" } });
  });
});
