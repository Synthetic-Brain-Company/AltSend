import {
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  contacts,
  createDb,
  type Db,
  domains,
  eq,
  messages,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authenticateApiKey,
  createApiKey,
  hashKeySecret,
  type KeyCaller,
  revokeApiKey,
} from "./api-keys.js";
import { sendTransactionalAs } from "./send-transactional-as.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const person = { type: "person" as const, id: "usr_example" };

describe("API keys", () => {
  const { db, close } = createDb(connectionString);
  const memory = makeMemoryBodyStore();
  const accountIds: string[] = [];
  let a = "";
  let b = "";

  const make = async (accountId = a, scopes: string[] = ["emails:send"]) => {
    const result = await createApiKey(db, {
      accountId,
      actor: person,
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("This should work.");
    return result.key;
  };
  const rowFor = async (id: string) => {
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    return row;
  };
  const keyCountFor = async (accountId: string) =>
    (await db.select().from(apiKeys).where(eq(apiKeys.accountId, accountId))).length;
  const logFor = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const callerOf = async (secret: string): Promise<KeyCaller> => {
    const result = await authenticateApiKey(db, secret);
    if (!result.ok) throw new Error("This should work.");
    return result.caller;
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Keys A" }, { name: "Example Keys B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await db.insert(domains).values([
      { accountId: a, name: "verified.example.com", status: "verified" },
      { accountId: b, name: "other.example.com", status: "verified" },
    ]);
  });

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
    for (const id of accountIds) {
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("createApiKey", () => {
    it("shows the secret once, and saves only its hash and the last 4 characters", async () => {
      const key = await make();
      expect(key.id).toMatch(/^key_[0-9A-Za-z]{24}$/);
      expect(key.secret).toMatch(/^sk_[A-Za-z0-9_-]{43}$/);
      expect(key.last4).toBe(key.secret.slice(-4));
      const row = await rowFor(key.id);
      expect(row).toMatchObject({
        accountId: a,
        name: "Example key",
        scopes: ["emails:send"],
        last4: key.last4,
        keyHash: await hashKeySecret(key.secret),
        revokedAt: null,
      });
      // No column holds the secret, not even part of it.
      expect(JSON.stringify(row)).not.toContain(key.secret);
      expect(JSON.stringify(row)).not.toContain(key.secret.slice(3, 20));
    });

    it("logs the key by ID, with no secret and no hash", async () => {
      const key = await make();
      const entries = (await logFor(a)).filter((entry) => entry.targetId === key.id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        accountId: a,
        actorType: "person",
        actorId: "usr_example",
        action: "api_key.created",
        targetType: "api_key",
      });
      const text = JSON.stringify(await logFor(a));
      expect(text).not.toContain(key.secret);
      expect(text).not.toContain(await hashKeySecret(key.secret));
    });

    it("gives every key its own secret and hash", async () => {
      const first = await make();
      const second = await make();
      expect(first.secret).not.toBe(second.secret);
      expect((await rowFor(first.id))?.keyHash).not.toBe((await rowFor(second.id))?.keyHash);
    });

    it("trims the name and keeps each scope once", async () => {
      const result = await createApiKey(db, {
        accountId: a,
        actor: person,
        name: "  Example key  ",
        scopes: ["emails:send", "emails:send"],
      });
      if (!result.ok) throw new Error("This should work.");
      expect(result.key).toMatchObject({ name: "Example key", scopes: ["emails:send"] });
      expect((await rowFor(result.key.id))?.scopes).toEqual(["emails:send"]);
    });

    it.each([
      ["an empty name", ""],
      ["a name of spaces", "   "],
      ["a name over 100 characters", "x".repeat(101)],
    ])("refuses %s and saves nothing", async (_label, name) => {
      const before = await keyCountFor(a);
      const logBefore = (await logFor(a)).length;
      const result = await createApiKey(db, {
        accountId: a,
        actor: person,
        name,
        scopes: ["emails:send"],
      });
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "invalid_key_name", field: "name" }),
      });
      expect(await keyCountFor(a)).toBe(before);
      expect((await logFor(a)).length).toBe(logBefore);
    });

    it.each([
      ["no scopes", []],
      ["an unknown scope", ["emails:delete"]],
      ["a good scope with an unknown one", ["emails:send", "broadcasts:approve"]],
    ])("refuses %s and saves nothing", async (_label, scopes) => {
      const before = await keyCountFor(a);
      const result = await createApiKey(db, {
        accountId: a,
        actor: person,
        name: "Example key",
        scopes,
      });
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "invalid_scopes", field: "scopes" }),
      });
      expect(await keyCountFor(a)).toBe(before);
    });
  });

  describe("the table", () => {
    const row = (overrides: Partial<typeof apiKeys.$inferInsert> = {}) => ({
      accountId: a,
      name: "Example key",
      keyHash: `hash-${Math.random().toString(36).slice(2)}`,
      last4: "abcd",
      scopes: ["emails:send"],
      ...overrides,
    });

    it("refuses a repeated hash, empty scopes, a bad last4 and a bad name", async () => {
      const first = row();
      await db.insert(apiKeys).values(first);
      await expect(db.insert(apiKeys).values(row({ keyHash: first.keyHash }))).rejects.toThrow();
      await expect(db.insert(apiKeys).values(row({ scopes: [] }))).rejects.toThrow();
      await expect(db.insert(apiKeys).values(row({ last4: "abc" }))).rejects.toThrow();
      await expect(db.insert(apiKeys).values(row({ name: "" }))).rejects.toThrow();
      await expect(db.insert(apiKeys).values(row({ accountId: "acc_missing" }))).rejects.toThrow();
    });
  });

  describe("authenticateApiKey", () => {
    it("gives the account, the key and the scopes, and nothing else", async () => {
      const key = await make();
      expect(await authenticateApiKey(db, key.secret)).toEqual({
        ok: true,
        caller: {
          kind: "key",
          accountId: a,
          keyId: key.id,
          scopes: ["emails:send"],
          approvalMode: "pending_approval",
          dailyWriteLimit: null,
          expiresAt: null,
        },
      });
    });

    it("gives a key the account it was made for", async () => {
      const key = await make(b);
      expect((await callerOf(key.secret)).accountId).toBe(b);
    });

    it("refuses a secret nobody has, and a secret that is one character off", async () => {
      const key = await make();
      const last = key.secret.slice(-1) === "A" ? "B" : "A";
      const changed = `${key.secret.slice(0, -1)}${last}`;
      const unknown = await authenticateApiKey(db, changed);
      expect(unknown).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "invalid_key" }),
      });
    });

    it("gives a badly formed secret the same answer, and never asks the database", async () => {
      const key = await make();
      // The answer for a secret that is well formed but unknown.
      const unknown = await authenticateApiKey(db, `sk_${"Z".repeat(43)}`);
      expect(unknown).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "invalid_key" }),
      });
      const broken = {
        select() {
          throw new Error("The database must not be asked.");
        },
      } as unknown as Db;
      for (const bad of [
        "",
        "sk_",
        "sk_short",
        key.secret.slice(3),
        `${key.secret}x`,
        `xx_${key.secret.slice(3)}`,
        ` ${key.secret}`,
        `${key.secret}\n`,
        key.secret.toUpperCase(),
      ]) {
        expect(await authenticateApiKey(broken, bad)).toEqual(unknown);
      }
    });

    it("refuses a revoked key with the same answer as an unknown key", async () => {
      const key = await make();
      const unknownSecret = `${key.secret.slice(0, -1)}${key.secret.endsWith("A") ? "B" : "A"}`;
      const unknown = await authenticateApiKey(db, unknownSecret);
      await revokeApiKey(db, { accountId: a, actor: person, keyId: key.id });
      expect(await authenticateApiKey(db, key.secret)).toEqual(unknown);
    });

    it("grants nothing for a scope this code does not know", async () => {
      const secret = `sk_${"Q".repeat(43)}`;
      await db.insert(apiKeys).values({
        accountId: a,
        name: "Old key",
        keyHash: await hashKeySecret(secret),
        last4: "QQQQ",
        scopes: ["emails:send", "legacy:old"],
      });
      expect((await callerOf(secret)).scopes).toEqual(["emails:send"]);
    });
  });

  describe("revokeApiKey", () => {
    it("stops the key and logs it once, even when called twice", async () => {
      const key = await make();
      const first = await revokeApiKey(db, { accountId: a, actor: person, keyId: key.id });
      expect(first).toEqual({ ok: true, alreadyRevoked: false });
      expect((await rowFor(key.id))?.revokedAt).not.toBeNull();
      const second = await revokeApiKey(db, { accountId: a, actor: person, keyId: key.id });
      expect(second).toEqual({ ok: true, alreadyRevoked: true });
      const entries = (await logFor(a)).filter(
        (entry) => entry.targetId === key.id && entry.action === "api_key.revoked",
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ actorType: "person", actorId: "usr_example" });
    });

    it("says not found for another account's key, and leaves it working", async () => {
      const theirs = await make(b);
      const result = await revokeApiKey(db, { accountId: a, actor: person, keyId: theirs.id });
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "key_not_found" }),
      });
      expect((await rowFor(theirs.id))?.revokedAt).toBeNull();
      expect((await authenticateApiKey(db, theirs.secret)).ok).toBe(true);
      const missing = await revokeApiKey(db, { accountId: a, actor: person, keyId: "key_missing" });
      expect(missing).toEqual(result);
      expect(
        (await logFor(b)).filter(
          (entry) => entry.targetId === theirs.id && entry.action === "api_key.revoked",
        ),
      ).toHaveLength(0);
    });
  });

  describe("sendTransactionalAs", () => {
    const email = (overrides: Record<string, unknown> = {}) => ({
      from: "hello@verified.example.com",
      to: `person${Math.random().toString(36).slice(2, 8)}@example.org`,
      subject: "Example subject",
      text: "Hello from the key test.",
      ...overrides,
    });
    const messageCount = async (accountId: string) =>
      (await db.select().from(messages).where(eq(messages.accountId, accountId))).length;

    it("sends for the key's account, and writes the key as the actor", async () => {
      const caller = await callerOf((await make()).secret);
      const result = await sendTransactionalAs(db, caller, email(), { bodies: memory });
      if (!result.ok) throw new Error("This should work.");
      const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
      expect(message).toMatchObject({ accountId: a, stream: "transactional", status: "queued" });
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.targetId, result.messageId),
            eq(activityLogEntries.action, "message.queued"),
          ),
        );
      expect(entry).toMatchObject({ accountId: a, actorType: "key", actorId: caller.keyId });
    });

    it("refuses a key without the emails:send scope, and saves nothing", async () => {
      const caller: KeyCaller = { kind: "key", accountId: a, keyId: "key_example", scopes: [] };
      const before = await messageCount(a);
      const putsBefore = memory.puts.length;
      const result = await sendTransactionalAs(db, caller, email(), { bodies: memory });
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "missing_scope" }),
      });
      expect(await messageCount(a)).toBe(before);
      expect(memory.puts.length).toBe(putsBefore);
    });

    it("cannot be pointed at another account, even with an account ID in the input", async () => {
      const caller = await callerOf((await make(a)).secret);
      const sneaky = { ...email(), accountId: b, actor: { type: "system" } };
      const beforeB = await messageCount(b);
      const result = await sendTransactionalAs(db, caller, sneaky, { bodies: memory });
      if (!result.ok) throw new Error("This should work.");
      const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
      expect(message?.accountId).toBe(a);
      expect(await messageCount(b)).toBe(beforeB);
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.targetId, result.messageId),
            eq(activityLogEntries.action, "message.queued"),
          ),
        );
      expect(entry).toMatchObject({ actorType: "key", actorId: caller.keyId });
    });

    it("does not let a key send from another account's domain", async () => {
      const caller = await callerOf((await make(a)).secret);
      const before = await messageCount(a);
      const result = await sendTransactionalAs(
        db,
        caller,
        email({ from: "hello@other.example.com" }),
        { bodies: memory },
      );
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "sender_domain_not_found" }),
      });
      expect(await messageCount(a)).toBe(before);
    });
  });
});
