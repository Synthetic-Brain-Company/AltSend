import { accounts, activityLogEntries, apiKeys, createDb, eq, inArray } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, hashKeySecret } from "./api-keys.js";
import { pauseKeyAs, rotateKeyAs } from "./key-control.js";

// Swapping a key for a new one (D-117). Needs a migrated Postgres. Run `pnpm db:migrate:local`,
// then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MISSING_KEY = "key_000000000000000000000000";
const HOUR = 3_600_000;

describe("rotating a key (D-117)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Rotation ${Date.now()} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    controls: { approvalMode?: string; dailyWriteLimit?: number | null; name?: string } = {},
  ) {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: controls.name ?? "Example key",
      scopes,
      ...(controls.approvalMode === undefined ? {} : { approvalMode: controls.approvalMode }),
      ...(controls.dailyWriteLimit === undefined
        ? {}
        : { dailyWriteLimit: controls.dailyWriteLimit }),
    });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { id: made.key.id, secret: made.key.secret, caller: auth.caller };
  }

  // An account with a key that rotates (the manager) and a key that is swapped (the target).
  async function setup(
    options: {
      targetScopes?: ApiKeyScope[];
      managerScopes?: ApiKeyScope[];
      targetControls?: { approvalMode?: string; dailyWriteLimit?: number | null; name?: string };
      managerControls?: { approvalMode?: string; dailyWriteLimit?: number | null };
    } = {},
  ) {
    const accountId = await makeAccount();
    const manager = await makeKey(
      accountId,
      options.managerScopes ?? ["keys:write", "emails:send", "emails:read", "contacts:read"],
      options.managerControls,
    );
    const target = await makeKey(
      accountId,
      options.targetScopes ?? ["emails:send", "emails:read"],
      options.targetControls,
    );
    return { accountId, manager, target };
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    if (!row) throw new Error("No row.");
    return row;
  };
  const keysOf = (accountId: string) =>
    db.select().from(apiKeys).where(eq(apiKeys.accountId, accountId));
  const actions = async (accountId: string) =>
    (
      await db
        .select({ action: activityLogEntries.action })
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, accountId))
    )
      .map((row) => row.action)
      .sort();
  const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  it("makes a new key with the same name, scopes and controls, and stops the old key at once", async () => {
    const s = await setup({
      targetScopes: ["emails:send", "contacts:read"],
      targetControls: { approvalMode: "blocked", dailyWriteLimit: 50, name: "Billing agent" },
      managerControls: { approvalMode: "blocked", dailyWriteLimit: 100 },
    });
    const result = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    if (!result.ok) throw new Error(`Rotation failed: ${result.error.code}`);
    expect(result.key).toMatchObject({
      name: "Billing agent",
      scopes: ["emails:send", "contacts:read"],
      approvalMode: "blocked",
      dailyWriteLimit: 50,
    });
    expect(result.key.id).not.toBe(s.target.id);
    expect(result.key.secret).not.toBe(s.target.secret);
    expect(result.replaced).toEqual({ id: s.target.id, status: "revoked", expiresAt: null });
    expect((await authenticateApiKey(db, result.key.secret)).ok).toBe(true);
    const oldAuth = await authenticateApiKey(db, s.target.secret);
    expect(!oldAuth.ok && oldAuth.error.code).toBe("invalid_key");
    expect((await rowOf(s.target.id)).revokedAt).not.toBeNull();
  });

  it("stores only the hash of the new secret, and logs by key ID with no secret", async () => {
    const s = await setup();
    const result = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    if (!result.ok) throw new Error("Rotation failed.");
    const row = await rowOf(result.key.id);
    expect(row.keyHash).toBe(await hashKeySecret(result.key.secret));
    expect(JSON.stringify(row)).not.toContain(result.key.secret);
    expect(row.last4).toBe(result.key.secret.slice(-4));
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, s.accountId));
    expect(JSON.stringify(entries)).not.toContain(result.key.secret);
    expect(JSON.stringify(entries)).not.toContain(s.target.secret);
    expect(await actions(s.accountId)).toEqual(
      ["api_key.created", "api_key.created", "api_key.created", "api_key.revoked"].sort(),
    );
    const revoked = entries.find((entry) => entry.action === "api_key.revoked");
    expect(revoked).toMatchObject({
      actorType: "key",
      actorId: s.manager.id,
      targetId: s.target.id,
    });
  });

  it("lets the old key work until the time that was given, then refuses it with key_expired", async () => {
    const s = await setup();
    const until = inHours(2);
    const result = await rotateKeyAs(db, s.manager.caller, {
      keyId: s.target.id,
      oldKeyExpiresAt: until,
    });
    if (!result.ok) throw new Error("Rotation failed.");
    expect(result.replaced).toEqual({ id: s.target.id, status: "expiring", expiresAt: until });
    expect((await rowOf(s.target.id)).expiresAt?.getTime()).toBe(until.getTime());
    expect((await rowOf(s.target.id)).revokedAt).toBeNull();
    expect((await authenticateApiKey(db, s.target.secret)).ok).toBe(true);
    expect((await authenticateApiKey(db, result.key.secret)).ok).toBe(true);
    expect(await actions(s.accountId)).toContain("api_key.expiry_set");
    // The time comes.
    await db
      .update(apiKeys)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiKeys.id, s.target.id));
    const late = await authenticateApiKey(db, s.target.secret);
    expect(!late.ok && late.error.code).toBe("key_expired");
    expect(!late.ok && late.error.message).toMatch(/expired/);
    expect((await authenticateApiKey(db, result.key.secret)).ok).toBe(true);
  });

  it("keeps an earlier stop time: the time can only get closer", async () => {
    const s = await setup();
    const soon = inHours(1);
    await db.update(apiKeys).set({ expiresAt: soon }).where(eq(apiKeys.id, s.target.id));
    const later = await rotateKeyAs(db, s.manager.caller, {
      keyId: s.target.id,
      oldKeyExpiresAt: inHours(5),
    });
    expect(later.ok && later.replaced.expiresAt?.getTime()).toBe(soon.getTime());
    expect((await rowOf(s.target.id)).expiresAt?.getTime()).toBe(soon.getTime());
    const s2 = await setup();
    await db
      .update(apiKeys)
      .set({ expiresAt: inHours(5) })
      .where(eq(apiKeys.id, s2.target.id));
    const earlier = inHours(0.5);
    const sooner = await rotateKeyAs(db, s2.manager.caller, {
      keyId: s2.target.id,
      oldKeyExpiresAt: earlier,
    });
    expect(sooner.ok && sooner.replaced.expiresAt?.getTime()).toBe(earlier.getTime());
  });

  it("refuses a stop time that is not in the future, and makes nothing", async () => {
    const s = await setup();
    for (const oldKeyExpiresAt of [new Date(Date.now() - 1000), new Date(0), new Date()]) {
      const result = await rotateKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        oldKeyExpiresAt,
      });
      expect(!result.ok && result.error).toMatchObject({
        code: "invalid_key_expiry",
        field: "oldKeyExpiresAt",
      });
    }
    expect(await keysOf(s.accountId)).toHaveLength(2);
    expect((await authenticateApiKey(db, s.target.secret)).ok).toBe(true);
  });

  it("refuses a key that is revoked, expired or paused, and makes nothing", async () => {
    const s = await setup();
    const revoked = await makeKey(s.accountId, ["emails:read"]);
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, revoked.id));
    const expired = await makeKey(s.accountId, ["emails:read"]);
    await db
      .update(apiKeys)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiKeys.id, expired.id));
    const paused = await makeKey(s.accountId, ["emails:read"]);
    const pause = await pauseKeyAs(db, s.manager.caller, { keyId: paused.id });
    expect(pause.ok).toBe(true);
    const before = (await keysOf(s.accountId)).length;
    for (const id of [revoked.id, expired.id, paused.id]) {
      const result = await rotateKeyAs(db, s.manager.caller, { keyId: id });
      expect(!result.ok && result.error).toMatchObject({ code: "key_not_active", field: "id" });
    }
    expect(await keysOf(s.accountId)).toHaveLength(before);
    expect((await rowOf(paused.id)).pausedAt).not.toBeNull();
    expect((await rowOf(paused.id)).revokedAt).toBeNull();
  });

  it("gives key_not_found for an unknown ID, a bad ID and a key of another account, and changes nothing", async () => {
    const mine = await setup();
    const theirs = await setup();
    for (const keyId of [MISSING_KEY, "nope", theirs.target.id]) {
      const result = await rotateKeyAs(db, mine.manager.caller, { keyId });
      expect(!result.ok && result.error.code, keyId).toBe("key_not_found");
    }
    expect(await keysOf(mine.accountId)).toHaveLength(2);
    expect(await keysOf(theirs.accountId)).toHaveLength(2);
    expect((await authenticateApiKey(db, theirs.target.secret)).ok).toBe(true);
  });

  it("needs the keys:write scope", async () => {
    const s = await setup({ managerScopes: ["emails:read", "keys:read"] });
    const result = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    expect(!result.ok && result.error.code).toBe("missing_scope");
    expect(await keysOf(s.accountId)).toHaveLength(2);
  });

  it("cannot rotate a key that has keys:write: a key cannot make a key that makes keys", async () => {
    const s = await setup({ targetScopes: ["keys:write", "emails:read"] });
    const result = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    expect(!result.ok && result.error.code).toBe("invalid_scopes");
    // A key cannot even swap itself.
    const self = await rotateKeyAs(db, s.manager.caller, { keyId: s.manager.id });
    expect(!self.ok && self.error.code).toBe("invalid_scopes");
    expect(await keysOf(s.accountId)).toHaveLength(2);
    expect((await authenticateApiKey(db, s.target.secret)).ok).toBe(true);
    expect((await authenticateApiKey(db, s.manager.secret)).ok).toBe(true);
  });

  it("cannot give a scope that the caller lacks, and leaves the old key working", async () => {
    const s = await setup({
      managerScopes: ["keys:write", "emails:read"],
      targetScopes: ["emails:read", "contacts:write"],
    });
    const result = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    expect(!result.ok && result.error).toMatchObject({ code: "invalid_scopes" });
    expect(!result.ok && result.error.message).toContain("contacts:write");
    expect(await keysOf(s.accountId)).toHaveLength(2);
    expect((await authenticateApiKey(db, s.target.secret)).ok).toBe(true);
  });

  it("cannot give more freedom than the caller has", async () => {
    const blocked = await setup({ managerControls: { approvalMode: "blocked" } });
    const a = await rotateKeyAs(db, blocked.manager.caller, { keyId: blocked.target.id });
    expect(!a.ok && a.error.code).toBe("invalid_approval_mode");
    const limited = await setup({ managerControls: { dailyWriteLimit: 5 } });
    const b = await rotateKeyAs(db, limited.manager.caller, { keyId: limited.target.id });
    expect(!b.ok && b.error.code).toBe("invalid_key_limit");
    const higher = await setup({
      managerControls: { dailyWriteLimit: 5 },
      targetControls: { dailyWriteLimit: 50 },
    });
    const c = await rotateKeyAs(db, higher.manager.caller, { keyId: higher.target.id });
    expect(!c.ok && c.error.code).toBe("invalid_key_limit");
    for (const s of [blocked, limited, higher]) {
      expect(await keysOf(s.accountId)).toHaveLength(2);
      expect((await authenticateApiKey(db, s.target.secret)).ok).toBe(true);
    }
  });

  it("is stopped by the daily limit of the caller", async () => {
    const s = await setup({
      managerControls: { dailyWriteLimit: 1 },
      targetControls: { dailyWriteLimit: 1 },
    });
    await db.insert(activityLogEntries).values({
      accountId: s.accountId,
      actorType: "key",
      actorId: s.manager.id,
      action: "list.created",
    });
    const result = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    expect(!result.ok && result.error.code).toBe("key_limit_reached");
    expect(await keysOf(s.accountId)).toHaveLength(2);
    expect((await rowOf(s.target.id)).revokedAt).toBeNull();
  });

  it("gives a key that has no expiry, or one in the future, full use on every call", async () => {
    const s = await setup();
    expect((await rowOf(s.target.id)).expiresAt).toBeNull();
    await db
      .update(apiKeys)
      .set({ expiresAt: inHours(24) })
      .where(eq(apiKeys.id, s.target.id));
    const auth = await authenticateApiKey(db, s.target.secret);
    expect(auth.ok && auth.caller.keyId).toBe(s.target.id);
  });

  it("works for a mix of calls: two swaps in a row give two new keys and one stopped chain", async () => {
    const s = await setup();
    const first = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    if (!first.ok) throw new Error("Rotation failed.");
    const second = await rotateKeyAs(db, s.manager.caller, { keyId: first.key.id });
    expect(second.ok && second.replaced.id).toBe(first.key.id);
    expect((await authenticateApiKey(db, s.target.secret)).ok).toBe(false);
    expect((await authenticateApiKey(db, first.key.secret)).ok).toBe(false);
    expect(second.ok && (await authenticateApiKey(db, second.key.secret)).ok).toBe(true);
    // The old key cannot be swapped a second time.
    const again = await rotateKeyAs(db, s.manager.caller, { keyId: s.target.id });
    expect(!again.ok && again.error.code).toBe("key_not_active");
  });
});
