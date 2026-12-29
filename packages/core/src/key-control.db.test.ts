import {
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  approvalRequests,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import {
  type ApiKeyScope,
  authenticateApiKey,
  createApiKey,
  hashKeySecret,
  type KeyCaller,
} from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { type DomainIdentityClient, removeDomainAs } from "./domain-setup.js";
import {
  checkWriteLimit,
  createKeyAs,
  pauseKeyAs,
  resumeKeyAs,
  revokeKeyAs,
  updateKeyControlsAs,
} from "./key-control.js";
import type { PersonCaller, PersonRole } from "./person-caller.js";
import { sendTransactionalAs } from "./send-transactional-as.js";
import { makeMemoryBodyStore } from "./test-support.js";
import { upsertContactAs } from "./upsert-contact.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ses: DomainIdentityClient = {
  create: async () => ({ ok: true, identity: { state: "pending", dkimTokens: ["aaa111"] } }),
  get: async () => ({ ok: true, identity: { state: "pending", dkimTokens: ["aaa111"] } }),
  remove: async () => ({ ok: true }),
};

describe("key control", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Key Control ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  // Makes a key the way a person would, and gives back the caller that the API would build for it.
  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    controls: { approvalMode?: string; dailyWriteLimit?: number | null } = {},
  ) {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
      ...controls,
    });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { id: made.key.id, secret: made.key.secret, caller: auth.caller };
  }
  const reload = async (key: { secret: string }) => {
    const auth = await authenticateApiKey(db, key.secret);
    return auth;
  };

  const person = (accountId: string, role: PersonRole = "owner"): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role,
  });
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    if (!row) throw new Error("No row.");
    return row;
  };
  const actions = async (accountId: string) =>
    (
      await db
        .select({ action: activityLogEntries.action })
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, accountId))
    )
      .map((row) => row.action)
      .sort();
  const logAs = (accountId: string, keyId: string, action: string, at?: Date) =>
    db.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      actorId: keyId,
      action,
      targetType: "thing",
      targetId: "x",
      ...(at === undefined ? {} : { createdAt: at }),
    });

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("createKeyAs", () => {
    it("makes a key with the scopes asked, shows the secret once, and logs it", async () => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:send", "emails:read"]);
      const result = await createKeyAs(db, maker.caller, {
        name: "  Agent key  ",
        scopes: ["emails:send", "emails:read", "emails:read"],
      });
      expect(result).toMatchObject({
        ok: true,
        key: {
          name: "Agent key",
          scopes: ["emails:send", "emails:read"],
          approvalMode: "pending_approval",
          dailyWriteLimit: null,
        },
      });
      if (!result.ok) return;
      const { key } = result;
      expect(key.secret).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
      expect(key.last4).toBe(key.secret.slice(-4));
      const row = await rowOf(key.id);
      expect(row).toMatchObject({ accountId: account, name: "Agent key", last4: key.last4 });
      expect(row.keyHash).toBe(await hashKeySecret(key.secret));
      expect(JSON.stringify(row)).not.toContain(key.secret);
      expect(await actions(account)).toEqual(["api_key.created", "api_key.created"]);
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(eq(activityLogEntries.accountId, account), eq(activityLogEntries.actorType, "key")),
        );
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: maker.id,
        targetType: "api_key",
        targetId: key.id,
      });
      expect(JSON.stringify(entry)).not.toContain(key.secret);
      // The new key works, and is in the same account.
      expect(await reload(key)).toMatchObject({
        ok: true,
        caller: { accountId: account, keyId: key.id },
      });
    });

    it("gives the new key the controls that were asked", async () => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"]);
      const result = await createKeyAs(db, maker.caller, {
        name: "Limited",
        scopes: ["emails:read"],
        approvalMode: "blocked",
        dailyWriteLimit: 25,
      });
      expect(result).toMatchObject({
        ok: true,
        key: { approvalMode: "blocked", dailyWriteLimit: 25 },
      });
      if (!result.ok) return;
      expect(await reload(result.key)).toMatchObject({
        ok: true,
        caller: { approvalMode: "blocked", dailyWriteLimit: 25 },
      });
    });

    it("needs the keys:write scope, and makes nothing without it", async () => {
      const account = await makeAccount();
      const reader = await makeKey(account, ["keys:read", "emails:read"]);
      const result = await createKeyAs(db, reader.caller, {
        name: "Nope",
        scopes: ["emails:read"],
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(await db.select().from(apiKeys).where(eq(apiKeys.accountId, account))).toHaveLength(1);
    });

    it("never gives keys:write, so a key cannot make a key that makes keys", async () => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"]);
      const result = await createKeyAs(db, maker.caller, {
        name: "Bad",
        scopes: ["emails:read", "keys:write"],
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_scopes", field: "scopes" },
      });
      expect(await db.select().from(apiKeys).where(eq(apiKeys.accountId, account))).toHaveLength(1);
    });

    it("gives only the scopes that the caller has, and names the ones it lacks", async () => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"]);
      const result = await createKeyAs(db, maker.caller, {
        name: "Bad",
        scopes: ["emails:read", "emails:send", "domains:write"],
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_scopes", field: "scopes" },
      });
      if (result.ok) return;
      expect(result.error.message).toContain("emails:send");
      expect(result.error.message).toContain("domains:write");
      expect(result.error.message).not.toContain("emails:read,");
      expect(await db.select().from(apiKeys).where(eq(apiKeys.accountId, account))).toHaveLength(1);
    });

    it.each([[[]], [["nonsense"]], [["emails:read", "nonsense"]]])(
      "refuses the scopes %j",
      async (scopes) => {
        const account = await makeAccount();
        const maker = await makeKey(account, ["keys:write", "emails:read"]);
        const result = await createKeyAs(db, maker.caller, { name: "Bad", scopes });
        expect(result).toMatchObject({ ok: false, error: { code: "invalid_scopes" } });
      },
    );

    it.each(["", "   ", "x".repeat(101)])("refuses the name %j", async (name) => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"]);
      const result = await createKeyAs(db, maker.caller, { name, scopes: ["emails:read"] });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_key_name", field: "name" },
      });
    });

    it.each(["always", "", "PENDING_APPROVAL"])(
      "refuses the approval mode %j",
      async (approvalMode) => {
        const account = await makeAccount();
        const maker = await makeKey(account, ["keys:write", "emails:read"]);
        const result = await createKeyAs(db, maker.caller, {
          name: "Bad",
          scopes: ["emails:read"],
          approvalMode,
        });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_approval_mode", field: "approvalMode" },
        });
      },
    );

    it.each([0, -1, 1.5, 1_000_001, Number.NaN])("refuses the daily limit %s", async (limit) => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"]);
      const result = await createKeyAs(db, maker.caller, {
        name: "Bad",
        scopes: ["emails:read"],
        dailyWriteLimit: limit,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_key_limit", field: "dailyWriteLimit" },
      });
    });

    it.each([1, 1_000_000])("accepts the daily limit %s", async (limit) => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"]);
      const result = await createKeyAs(db, maker.caller, {
        name: "Edge",
        scopes: ["emails:read"],
        dailyWriteLimit: limit,
      });
      expect(result).toMatchObject({ ok: true, key: { dailyWriteLimit: limit } });
    });

    it("lets a key that cannot ask for approval make only keys that cannot ask either", async () => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"], {
        approvalMode: "blocked",
      });
      const loose = await createKeyAs(db, maker.caller, { name: "Loose", scopes: ["emails:read"] });
      expect(loose).toMatchObject({
        ok: false,
        error: { code: "invalid_approval_mode", field: "approvalMode" },
      });
      const same = await createKeyAs(db, maker.caller, {
        name: "Same",
        scopes: ["emails:read"],
        approvalMode: "blocked",
      });
      expect(same).toMatchObject({ ok: true, key: { approvalMode: "blocked" } });
    });

    it("lets a key with a daily limit make only keys with a limit that is not higher", async () => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"], { dailyWriteLimit: 10 });
      for (const dailyWriteLimit of [undefined, null, 11]) {
        const result = await createKeyAs(db, maker.caller, {
          name: "Loose",
          scopes: ["emails:read"],
          dailyWriteLimit,
        });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_key_limit", field: "dailyWriteLimit" },
        });
      }
      const same = await createKeyAs(db, maker.caller, {
        name: "Same",
        scopes: ["emails:read"],
        dailyWriteLimit: 10,
      });
      expect(same).toMatchObject({ ok: true, key: { dailyWriteLimit: 10 } });
      const lower = await createKeyAs(db, maker.caller, {
        name: "Lower",
        scopes: ["emails:read"],
        dailyWriteLimit: 3,
      });
      expect(lower).toMatchObject({ ok: true, key: { dailyWriteLimit: 3 } });
    });

    it("is stopped by its own daily limit", async () => {
      const account = await makeAccount();
      const maker = await makeKey(account, ["keys:write", "emails:read"], { dailyWriteLimit: 2 });
      const first = await createKeyAs(db, maker.caller, {
        name: "One",
        scopes: ["emails:read"],
        dailyWriteLimit: 2,
      });
      const second = await createKeyAs(db, maker.caller, {
        name: "Two",
        scopes: ["emails:read"],
        dailyWriteLimit: 2,
      });
      const third = await createKeyAs(db, maker.caller, {
        name: "Three",
        scopes: ["emails:read"],
        dailyWriteLimit: 2,
      });
      expect([first.ok, second.ok]).toEqual([true, true]);
      expect(third).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
    });
  });

  describe("revokeKeyAs", () => {
    it("revokes a key, logs it once, and the key stops working", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      const victim = await makeKey(account, ["emails:read"]);
      const result = await revokeKeyAs(db, manager.caller, { keyId: victim.id });
      expect(result).toMatchObject({ ok: true, changed: true, key: { id: victim.id } });
      if (!result.ok) return;
      expect(result.key.revokedAt).toBeInstanceOf(Date);
      expect(await reload(victim)).toMatchObject({ ok: false, error: { code: "invalid_key" } });
      const again = await revokeKeyAs(db, manager.caller, { keyId: victim.id });
      expect(again).toMatchObject({ ok: true, changed: false });
      expect(await actions(account)).toEqual([
        "api_key.created",
        "api_key.created",
        "api_key.revoked",
      ]);
    });

    it("lets a key revoke itself", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      const result = await revokeKeyAs(db, manager.caller, { keyId: manager.id });
      expect(result).toMatchObject({ ok: true, changed: true });
      expect(await reload(manager)).toMatchObject({ ok: false });
    });

    it("needs the keys:write scope", async () => {
      const account = await makeAccount();
      const reader = await makeKey(account, ["keys:read"]);
      const result = await revokeKeyAs(db, reader.caller, { keyId: reader.id });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect((await rowOf(reader.id)).revokedAt).toBeNull();
    });

    it("answers key_not_found for a bad ID and for another account's key, and leaves it working", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const manager = await makeKey(second, ["keys:write"]);
      const theirs = await makeKey(first, ["emails:read"]);
      for (const keyId of ["nonsense", "key_000000000000000000000000", theirs.id]) {
        const result = await revokeKeyAs(db, manager.caller, { keyId });
        expect(result).toMatchObject({ ok: false, error: { code: "key_not_found", field: "id" } });
      }
      expect((await rowOf(theirs.id)).revokedAt).toBeNull();
      expect(await actions(first)).toEqual(["api_key.created"]);
    });

    it("is not stopped by the daily limit", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"], { dailyWriteLimit: 1 });
      await logAs(account, manager.id, "contact.created");
      const result = await revokeKeyAs(db, manager.caller, { keyId: manager.id });
      expect(result).toMatchObject({ ok: true, changed: true });
    });
  });

  describe("pauseKeyAs and resumeKeyAs: the kill switch", () => {
    it("pauses a key at once, logs it once, and the key is refused with key_paused", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      const target = await makeKey(account, ["emails:read"]);
      const result = await pauseKeyAs(db, manager.caller, { keyId: target.id });
      expect(result).toMatchObject({ ok: true, changed: true, key: { id: target.id } });
      if (!result.ok) return;
      expect(result.key.pausedAt).toBeInstanceOf(Date);
      expect(await reload(target)).toMatchObject({ ok: false, error: { code: "key_paused" } });
      const again = await pauseKeyAs(db, manager.caller, { keyId: target.id });
      expect(again).toMatchObject({ ok: true, changed: false });
      expect(await actions(account)).toEqual([
        "api_key.created",
        "api_key.created",
        "api_key.paused",
      ]);
    });

    it("lets a key pause itself", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      expect(await pauseKeyAs(db, manager.caller, { keyId: manager.id })).toMatchObject({
        ok: true,
        changed: true,
      });
      expect(await reload(manager)).toMatchObject({ ok: false, error: { code: "key_paused" } });
    });

    it("leaves a revoked key alone", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      const target = await makeKey(account, ["emails:read"]);
      await revokeKeyAs(db, manager.caller, { keyId: target.id });
      const result = await pauseKeyAs(db, manager.caller, { keyId: target.id });
      expect(result).toMatchObject({ ok: true, changed: false });
      expect((await rowOf(target.id)).pausedAt).toBeNull();
    });

    it("needs the keys:write scope", async () => {
      const account = await makeAccount();
      const reader = await makeKey(account, ["keys:read"]);
      const result = await pauseKeyAs(db, reader.caller, { keyId: reader.id });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect((await rowOf(reader.id)).pausedAt).toBeNull();
    });

    it("answers key_not_found for a bad ID and for another account's key", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const manager = await makeKey(second, ["keys:write"]);
      const theirs = await makeKey(first, ["emails:read"]);
      for (const keyId of ["nonsense", theirs.id]) {
        const result = await pauseKeyAs(db, manager.caller, { keyId });
        expect(result).toMatchObject({ ok: false, error: { code: "key_not_found", field: "id" } });
      }
      expect((await rowOf(theirs.id)).pausedAt).toBeNull();
    });

    it("is not stopped by the daily limit", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"], { dailyWriteLimit: 1 });
      await logAs(account, manager.id, "contact.created");
      expect(await pauseKeyAs(db, manager.caller, { keyId: manager.id })).toMatchObject({
        ok: true,
        changed: true,
      });
    });

    it("refuses a paused key on every read, not only on writes", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      const target = await makeKey(account, ["emails:read"]);
      await pauseKeyAs(db, manager.caller, { keyId: target.id });
      const refused = await authenticateApiKey(db, target.secret);
      expect(refused).toMatchObject({ ok: false, error: { code: "key_paused" } });
      expect(JSON.stringify(refused)).not.toContain(target.secret);
    });

    it("lets an owner or an admin resume a key, and logs it", async () => {
      for (const role of ["owner", "admin"] as const) {
        const account = await makeAccount();
        const manager = await makeKey(account, ["keys:write"]);
        const target = await makeKey(account, ["emails:read"]);
        await pauseKeyAs(db, manager.caller, { keyId: target.id });
        const result = await resumeKeyAs(db, person(account, role), { keyId: target.id });
        expect(result).toMatchObject({ ok: true, changed: true, key: { pausedAt: null } });
        expect(await reload(target)).toMatchObject({ ok: true });
        const again = await resumeKeyAs(db, person(account, role), { keyId: target.id });
        expect(again).toMatchObject({ ok: true, changed: false });
        expect(await actions(account)).toEqual([
          "api_key.created",
          "api_key.created",
          "api_key.paused",
          "api_key.resumed",
        ]);
        const [entry] = await db
          .select()
          .from(activityLogEntries)
          .where(eq(activityLogEntries.action, "api_key.resumed"));
        expect(entry).toBeDefined();
      }
    });

    it.each(["developer", "marketer"] as const)("refuses a %s", async (role) => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      const target = await makeKey(account, ["emails:read"]);
      await pauseKeyAs(db, manager.caller, { keyId: target.id });
      const result = await resumeKeyAs(db, person(account, role), { keyId: target.id });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect(await reload(target)).toMatchObject({ ok: false, error: { code: "key_paused" } });
    });

    it("refuses a key, whatever its scopes, so a paused key cannot be freed by a key", async () => {
      const account = await makeAccount();
      const everything = await makeKey(account, [
        "keys:write",
        "keys:read",
        "approvals:read",
        "domains:write",
      ]);
      const target = await makeKey(account, ["emails:read"]);
      await pauseKeyAs(db, everything.caller, { keyId: target.id });
      const result = await resumeKeyAs(db, everything.caller, { keyId: target.id });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect((await rowOf(target.id)).pausedAt).not.toBeNull();
    });

    it("answers key_not_found for a bad ID and for another account's key", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const manager = await makeKey(first, ["keys:write"]);
      const theirs = await makeKey(first, ["emails:read"]);
      await pauseKeyAs(db, manager.caller, { keyId: theirs.id });
      for (const keyId of ["nonsense", theirs.id]) {
        const result = await resumeKeyAs(db, person(second), { keyId });
        expect(result).toMatchObject({ ok: false, error: { code: "key_not_found", field: "id" } });
      }
      expect((await rowOf(theirs.id)).pausedAt).not.toBeNull();
    });

    it("does not bring back a revoked key", async () => {
      const account = await makeAccount();
      const manager = await makeKey(account, ["keys:write"]);
      const target = await makeKey(account, ["emails:read"]);
      await pauseKeyAs(db, manager.caller, { keyId: target.id });
      await revokeKeyAs(db, manager.caller, { keyId: target.id });
      const result = await resumeKeyAs(db, person(account), { keyId: target.id });
      expect(result).toMatchObject({ ok: true, changed: false });
      expect(await reload(target)).toMatchObject({ ok: false, error: { code: "invalid_key" } });
    });
  });

  describe("updateKeyControlsAs", () => {
    it("changes the approval mode and the limit, and logs it", async () => {
      const account = await makeAccount();
      const target = await makeKey(account, ["emails:read"]);
      const result = await updateKeyControlsAs(db, person(account), {
        keyId: target.id,
        approvalMode: "blocked",
        dailyWriteLimit: 50,
      });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        key: { approvalMode: "blocked", dailyWriteLimit: 50 },
      });
      expect(await reload(target)).toMatchObject({
        caller: { approvalMode: "blocked", dailyWriteLimit: 50 },
      });
      expect(await actions(account)).toEqual(["api_key.controls_changed", "api_key.created"]);
    });

    it("changes only the field that is given, and null removes the limit", async () => {
      const account = await makeAccount();
      const target = await makeKey(account, ["emails:read"], {
        approvalMode: "blocked",
        dailyWriteLimit: 7,
      });
      const mode = await updateKeyControlsAs(db, person(account), {
        keyId: target.id,
        approvalMode: "pending_approval",
      });
      expect(mode).toMatchObject({
        ok: true,
        key: { approvalMode: "pending_approval", dailyWriteLimit: 7 },
      });
      const limit = await updateKeyControlsAs(db, person(account), {
        keyId: target.id,
        dailyWriteLimit: null,
      });
      expect(limit).toMatchObject({
        ok: true,
        key: { approvalMode: "pending_approval", dailyWriteLimit: null },
      });
      // The mode stays when only the limit is given, also when the mode is not the default.
      await updateKeyControlsAs(db, person(account), { keyId: target.id, approvalMode: "blocked" });
      const onlyLimit = await updateKeyControlsAs(db, person(account), {
        keyId: target.id,
        dailyWriteLimit: 9,
      });
      expect(onlyLimit).toMatchObject({
        ok: true,
        key: { approvalMode: "blocked", dailyWriteLimit: 9 },
      });
    });

    it("writes nothing and logs nothing when nothing changes", async () => {
      const account = await makeAccount();
      const target = await makeKey(account, ["emails:read"], { dailyWriteLimit: 7 });
      const result = await updateKeyControlsAs(db, person(account), {
        keyId: target.id,
        approvalMode: "pending_approval",
        dailyWriteLimit: 7,
      });
      expect(result).toMatchObject({ ok: true, changed: false });
      expect(await actions(account)).toEqual(["api_key.created"]);
    });

    it.each(["developer", "marketer"] as const)("refuses a %s", async (role) => {
      const account = await makeAccount();
      const target = await makeKey(account, ["emails:read"]);
      const result = await updateKeyControlsAs(db, person(account, role), {
        keyId: target.id,
        approvalMode: "blocked",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect((await rowOf(target.id)).approvalMode).toBe("pending_approval");
    });

    it("refuses a key, so a key cannot loosen its own limit", async () => {
      const account = await makeAccount();
      const self = await makeKey(account, ["keys:write"], {
        dailyWriteLimit: 5,
        approvalMode: "blocked",
      });
      const result = await updateKeyControlsAs(db, self.caller, {
        keyId: self.id,
        approvalMode: "pending_approval",
        dailyWriteLimit: null,
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect(await rowOf(self.id)).toMatchObject({ approvalMode: "blocked", dailyWriteLimit: 5 });
    });

    it("refuses a mode and a limit that are not allowed", async () => {
      const account = await makeAccount();
      const target = await makeKey(account, ["emails:read"]);
      expect(
        await updateKeyControlsAs(db, person(account), { keyId: target.id, approvalMode: "x" }),
      ).toMatchObject({ ok: false, error: { code: "invalid_approval_mode" } });
      expect(
        await updateKeyControlsAs(db, person(account), { keyId: target.id, dailyWriteLimit: 0 }),
      ).toMatchObject({ ok: false, error: { code: "invalid_key_limit" } });
      expect(await rowOf(target.id)).toMatchObject({
        approvalMode: "pending_approval",
        dailyWriteLimit: null,
      });
    });

    it("answers key_not_found for a bad ID and for another account's key", async () => {
      const first = await makeAccount();
      const second = await makeAccount();
      const theirs = await makeKey(first, ["emails:read"]);
      for (const keyId of ["nonsense", theirs.id]) {
        const result = await updateKeyControlsAs(db, person(second), {
          keyId,
          approvalMode: "blocked",
        });
        expect(result).toMatchObject({ ok: false, error: { code: "key_not_found", field: "id" } });
      }
      expect((await rowOf(theirs.id)).approvalMode).toBe("pending_approval");
    });
  });

  describe("checkWriteLimit", () => {
    const NOW = new Date("2026-12-22T15:30:00.000Z");
    const midnight = new Date("2026-12-22T00:00:00.000Z");

    it("gives nothing for a key with no limit, however much it did", async () => {
      const account = await makeAccount();
      const key = await makeKey(account, ["contacts:write"]);
      for (let i = 0; i < 3; i++) await logAs(account, key.id, "contact.created", midnight);
      expect(await checkWriteLimit(db, key.caller, NOW)).toBeNull();
    });

    it("lets a key do changes up to its limit, and refuses the next one", async () => {
      const account = await makeAccount();
      const key = await makeKey(account, ["contacts:write"], { dailyWriteLimit: 2 });
      expect(await checkWriteLimit(db, key.caller, NOW)).toBeNull();
      await logAs(account, key.id, "contact.created", midnight);
      expect(await checkWriteLimit(db, key.caller, NOW)).toBeNull();
      await logAs(account, key.id, "domain.added", NOW);
      expect(await checkWriteLimit(db, key.caller, NOW)).toMatchObject({
        code: "key_limit_reached",
      });
    });

    it("counts from the start of the UTC day: yesterday's changes do not count", async () => {
      const account = await makeAccount();
      const key = await makeKey(account, ["contacts:write"], { dailyWriteLimit: 1 });
      await logAs(account, key.id, "contact.created", new Date("2026-12-21T23:59:59.999Z"));
      expect(await checkWriteLimit(db, key.caller, NOW)).toBeNull();
      await logAs(account, key.id, "contact.created", midnight);
      expect(await checkWriteLimit(db, key.caller, NOW)).toMatchObject({
        code: "key_limit_reached",
      });
    });

    it("does not count sending mail, revoking or pausing", async () => {
      const account = await makeAccount();
      const key = await makeKey(account, ["contacts:write"], { dailyWriteLimit: 1 });
      for (const action of [
        "message.queued",
        "message.sent",
        "message.failed",
        "api_key.revoked",
        "api_key.paused",
      ]) {
        await logAs(account, key.id, action, NOW);
      }
      expect(await checkWriteLimit(db, key.caller, NOW)).toBeNull();
    });

    it("counts only this key's changes, in this account", async () => {
      const account = await makeAccount();
      const other = await makeAccount();
      const key = await makeKey(account, ["contacts:write"], { dailyWriteLimit: 1 });
      const sibling = await makeKey(account, ["contacts:write"]);
      const stranger = await makeKey(other, ["contacts:write"]);
      await logAs(account, sibling.id, "contact.created", NOW);
      await logAs(other, key.id, "contact.created", NOW);
      await logAs(other, stranger.id, "contact.created", NOW);
      await db.insert(activityLogEntries).values({
        accountId: account,
        actorType: "person",
        actorId: key.id,
        action: "contact.created",
      });
      expect(await checkWriteLimit(db, key.caller, NOW)).toBeNull();
    });

    it("stops the writes of core: contacts, and domain setup", async () => {
      const account = await makeAccount();
      const key = await makeKey(account, ["contacts:write", "domains:write"], {
        dailyWriteLimit: 2,
      });
      const name = `lim-${run}.example.com`;
      const first = await upsertContactAs(db, key.caller, { email: `a-${run}@example.org` });
      const second = await upsertContactAs(db, key.caller, { email: `b-${run}@example.org` });
      expect([first.ok, second.ok]).toEqual([true, true]);
      const third = await upsertContactAs(db, key.caller, { email: `c-${run}@example.org` });
      expect(third).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      const { addDomainAs, verifyDomainAs } = await import("./domain-setup.js");
      expect(await addDomainAs(db, key.caller, { name }, ses)).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
      expect(
        await verifyDomainAs(db, key.caller, { domainId: "dom_000000000000000000000000" }, ses),
      ).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      expect(
        await removeDomainAs(db, key.caller, { domainId: "dom_000000000000000000000000" }, ses),
      ).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      expect(await db.select().from(domains).where(eq(domains.accountId, account))).toEqual([]);
    });

    it("never holds a transactional email, even for a key that is at its limit", async () => {
      const account = await makeAccount();
      const key = await makeKey(account, ["emails:send", "contacts:write"], { dailyWriteLimit: 1 });
      await db
        .insert(domains)
        .values({ accountId: account, name: `send-${run}.example.com`, status: "verified" });
      await logAs(account, key.id, "contact.created", new Date());
      expect(await checkWriteLimit(db, key.caller)).toMatchObject({ code: "key_limit_reached" });
      const bodies = makeMemoryBodyStore();
      for (const n of [1, 2, 3]) {
        const result = await sendTransactionalAs(
          db,
          key.caller,
          {
            from: `hello@send-${run}.example.com`,
            to: `person${n}-${run}@example.org`,
            subject: "Example",
            text: "Example body.",
          },
          { bodies },
        );
        expect(result).toMatchObject({ ok: true });
      }
    });
  });

  describe("the approval mode", () => {
    async function setup(approvalMode: string) {
      const account = await makeAccount();
      const asker = await makeKey(account, ["domains:write"], { approvalMode });
      const added = await (await import("./domain-setup.js")).addDomainAs(
        db,
        asker.caller,
        { name: `mode-${++counter}-${run}.example.com` },
        ses,
      );
      if (!added.ok) throw new Error("Setup failed.");
      return { account, asker, domainId: added.domain.id };
    }

    it("saves a request for a person when the mode is pending_approval", async () => {
      const { account, asker, domainId } = await setup("pending_approval");
      const result = await removeDomainAs(db, asker.caller, { domainId }, ses);
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, account)),
      ).toHaveLength(1);
    });

    it("refuses and saves no request when the mode is blocked", async () => {
      const { account, asker, domainId } = await setup("blocked");
      const result = await removeDomainAs(db, asker.caller, { domainId }, ses);
      expect(result).toMatchObject({ ok: false, error: { code: "approval_required" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, account)),
      ).toEqual([]);
      expect((await db.select().from(domains).where(eq(domains.id, domainId)))[0]?.status).toBe(
        "pending",
      );
    });

    it("still lets a blocked key finish an action that a person already approved", async () => {
      const { account, asker, domainId } = await setup("pending_approval");
      const asked = await removeDomainAs(db, asker.caller, { domainId }, ses);
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await decideApprovalAs(db, person(account), {
        approvalId: asked.approvalId,
        decision: "approve",
      });
      await updateKeyControlsAs(db, person(account), { keyId: asker.id, approvalMode: "blocked" });
      const blocked = (await reload(asker)) as { ok: true; caller: KeyCaller };
      expect(blocked.caller.approvalMode).toBe("blocked");
      const result = await removeDomainAs(db, blocked.caller, { domainId }, ses);
      expect(result).toMatchObject({ ok: true, outcome: "removed", changed: true });
    });
  });

  it("keeps the database check on the daily limit", async () => {
    const account = await makeAccount();
    const key = await makeKey(account, ["emails:read"]);
    for (const bad of [0, 1_000_001]) {
      await expect(
        db.execute(sql`update api_keys set daily_write_limit = ${bad} where id = ${key.id}`),
      ).rejects.toThrow();
    }
  });
});
