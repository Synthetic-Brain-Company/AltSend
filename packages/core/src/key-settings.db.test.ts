import { accounts, activityLogEntries, apiKeys, createDb, eq, inArray } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey } from "./api-keys.js";
import { changeKeyAs, createKeyAs, pauseKeyAs, revokeKeyAs, rotateKeyAs } from "./key-control.js";
import { getKeyAs, listKeysAs } from "./list-keys.js";

// Key settings (D-118): a time for a key to stop, and a way to rename a key or move that time
// closer. Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MISSING_KEY = "key_000000000000000000000000";
const HOUR = 3_600_000;

describe("key settings (D-118)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Key Settings ${Date.now()} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    options: { name?: string; dailyWriteLimit?: number | null; expiresAt?: Date } = {},
  ) {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: options.name ?? "Example key",
      scopes,
      ...(options.dailyWriteLimit === undefined
        ? {}
        : { dailyWriteLimit: options.dailyWriteLimit }),
      ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
    });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { id: made.key.id, secret: made.key.secret, caller: auth.caller };
  }

  async function setup(options: { managerLimit?: number | null; managerExpiresAt?: Date } = {}) {
    const accountId = await makeAccount();
    const manager = await makeKey(accountId, ["keys:write", "keys:read", "emails:read"], {
      ...(options.managerLimit === undefined ? {} : { dailyWriteLimit: options.managerLimit }),
      ...(options.managerExpiresAt === undefined ? {} : { expiresAt: options.managerExpiresAt }),
    });
    const target = await makeKey(accountId, ["emails:read"], { name: "Target key" });
    return { accountId, manager, target };
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    if (!row) throw new Error("No row.");
    return row;
  };
  const logOf = async (accountId: string, action: string) =>
    (
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId))
    ).filter((entry) => entry.action === action);

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("a key that is made with a time to stop", () => {
    it("saves the time, gives it in the answer, and shows it when the key is read and listed", async () => {
      const s = await setup();
      const stop = inHours(5);
      const made = await createKeyAs(db, s.manager.caller, {
        name: "Contractor",
        scopes: ["emails:read"],
        expiresAt: stop,
      });
      if (!made.ok) throw new Error(`Make failed: ${made.error.code}`);
      expect(made.key.expiresAt).toEqual(stop);
      expect((await rowOf(made.key.id)).expiresAt).toEqual(stop);
      const read = await getKeyAs(db, s.manager.caller, { keyId: made.key.id });
      expect(read.ok && read.key.expiresAt).toEqual(stop);
      const list = await listKeysAs(db, s.manager.caller, {});
      const listed = list.ok ? list.keys.find((key) => key.id === made.key.id) : undefined;
      expect(listed?.expiresAt).toEqual(stop);
      const other = list.ok ? list.keys.find((key) => key.id === s.target.id) : undefined;
      expect(other?.expiresAt).toBeNull();
    });

    it("gives no time, and the key does not expire, when none is asked for", async () => {
      const s = await setup();
      const made = await createKeyAs(db, s.manager.caller, {
        name: "Forever",
        scopes: ["emails:read"],
      });
      if (!made.ok) throw new Error("Make failed.");
      expect(made.key.expiresAt).toBeNull();
      expect((await rowOf(made.key.id)).expiresAt).toBeNull();
    });

    it("refuses a time that has passed, and makes no key", async () => {
      const s = await setup();
      const before = await db.select().from(apiKeys).where(eq(apiKeys.accountId, s.accountId));
      const madeBefore = await logOf(s.accountId, "api_key.created");
      const made = await createKeyAs(db, s.manager.caller, {
        name: "Late",
        scopes: ["emails:read"],
        expiresAt: new Date(Date.now() - 1000),
      });
      expect(!made.ok && made.error).toMatchObject({
        code: "invalid_key_expiry",
        field: "expiresAt",
      });
      const after = await db.select().from(apiKeys).where(eq(apiKeys.accountId, s.accountId));
      expect(after.length).toBe(before.length);
      expect(await logOf(s.accountId, "api_key.created")).toHaveLength(madeBefore.length);
    });

    it("gives the key to the caller that is made: a key with a stop time shows it to the next call", async () => {
      const s = await setup();
      const stop = inHours(2);
      const timed = await makeKey(s.accountId, ["emails:read"], { expiresAt: stop });
      expect(timed.caller.expiresAt).toEqual(stop);
      expect(s.target.caller.expiresAt).toBeNull();
    });

    it("stops answering for the key after its time, and keeps answering before", async () => {
      const s = await setup();
      const timed = await makeKey(s.accountId, ["emails:read"], { expiresAt: inHours(1) });
      expect((await authenticateApiKey(db, timed.secret)).ok).toBe(true);
      await db
        .update(apiKeys)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(apiKeys.id, timed.id));
      const late = await authenticateApiKey(db, timed.secret);
      expect(!late.ok && late.error.code).toBe("key_expired");
    });
  });

  describe("a caller that stops working at a time", () => {
    it("must give a time for the keys that it makes, and the time cannot be later than its own", async () => {
      const own = inHours(3);
      const s = await setup({ managerExpiresAt: own });
      const none = await createKeyAs(db, s.manager.caller, {
        name: "No time",
        scopes: ["emails:read"],
      });
      expect(!none.ok && none.error).toMatchObject({
        code: "invalid_key_expiry",
        field: "expiresAt",
      });
      const later = await createKeyAs(db, s.manager.caller, {
        name: "Later",
        scopes: ["emails:read"],
        expiresAt: new Date(own.getTime() + 1000),
      });
      expect(!later.ok && later.error.code).toBe("invalid_key_expiry");
      const same = await createKeyAs(db, s.manager.caller, {
        name: "Same",
        scopes: ["emails:read"],
        expiresAt: own,
      });
      expect(same.ok && same.key.expiresAt).toEqual(own);
      const sooner = await createKeyAs(db, s.manager.caller, {
        name: "Sooner",
        scopes: ["emails:read"],
        expiresAt: inHours(1),
      });
      expect(sooner.ok).toBe(true);
      const keys = await db.select().from(apiKeys).where(eq(apiKeys.accountId, s.accountId));
      expect(keys.map((key) => key.name).sort()).toEqual([
        "Example key",
        "Same",
        "Sooner",
        "Target key",
      ]);
    });

    it("gives a swapped key the time of the caller, and gives no time when the caller has none", async () => {
      const own = inHours(3);
      const timed = await setup({ managerExpiresAt: own });
      const rotated = await rotateKeyAs(db, timed.manager.caller, { keyId: timed.target.id });
      expect(rotated.ok && rotated.key.expiresAt).toEqual(own);
      const plain = await setup();
      const swapped = await rotateKeyAs(db, plain.manager.caller, { keyId: plain.target.id });
      expect(swapped.ok && swapped.key.expiresAt).toBeNull();
    });
  });

  describe("changing a key", () => {
    it("needs the keys:write scope, and changes nothing without it", async () => {
      const s = await setup();
      const reader = await makeKey(s.accountId, ["keys:read"]);
      const result = await changeKeyAs(db, reader.caller, { keyId: s.target.id, name: "New" });
      expect(!result.ok && result.error.code).toBe("missing_scope");
      expect((await rowOf(s.target.id)).name).toBe("Target key");
    });

    it("gives key_not_found for a bad ID, a missing key and a key of another account", async () => {
      const s = await setup();
      const other = await setup();
      for (const keyId of ["nope", MISSING_KEY, other.target.id]) {
        const result = await changeKeyAs(db, s.manager.caller, { keyId, name: "Taken" });
        expect(!result.ok && result.error.code).toBe("key_not_found");
      }
      const row = await rowOf(other.target.id);
      expect(row.name).toBe("Target key");
      expect(await logOf(other.accountId, "api_key.renamed")).toHaveLength(0);
    });

    it("renames a key, trims the name, and writes one log entry that names the caller", async () => {
      const s = await setup();
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "  Support agent  ",
      });
      if (!result.ok) throw new Error(`Change failed: ${result.error.code}`);
      expect(result.changed).toBe(true);
      expect(result.key.name).toBe("Support agent");
      expect((await rowOf(s.target.id)).name).toBe("Support agent");
      const entries = await logOf(s.accountId, "api_key.renamed");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorType: "key",
        actorId: s.manager.id,
        targetType: "api_key",
        targetId: s.target.id,
      });
    });

    it("writes nothing and logs nothing when the name does not change", async () => {
      const s = await setup();
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "Target key",
      });
      expect(result.ok && result.changed).toBe(false);
      expect(await logOf(s.accountId, "api_key.renamed")).toHaveLength(0);
    });

    it("refuses an empty name and a name over 100 characters, and accepts exactly 100", async () => {
      const s = await setup();
      for (const name of ["", "   ", "x".repeat(101)]) {
        const result = await changeKeyAs(db, s.manager.caller, { keyId: s.target.id, name });
        expect(!result.ok && result.error).toMatchObject({
          code: "invalid_key_name",
          field: "name",
        });
      }
      expect((await rowOf(s.target.id)).name).toBe("Target key");
      const edge = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "y".repeat(100),
      });
      expect(edge.ok && edge.key.name).toBe("y".repeat(100));
    });

    it("sets a stop time on a key that has none, shows it, and logs one entry", async () => {
      const s = await setup();
      const stop = inHours(4);
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        expiresAt: stop,
      });
      if (!result.ok) throw new Error(`Change failed: ${result.error.code}`);
      expect(result.changed).toBe(true);
      expect(result.key.expiresAt).toEqual(stop);
      expect((await rowOf(s.target.id)).expiresAt).toEqual(stop);
      const entries = await logOf(s.accountId, "api_key.expiry_set");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ actorId: s.manager.id, targetId: s.target.id });
    });

    it("moves a stop time closer, and refuses a time that is later", async () => {
      const s = await setup();
      const first = inHours(10);
      await changeKeyAs(db, s.manager.caller, { keyId: s.target.id, expiresAt: first });
      const sooner = inHours(5);
      const closer = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        expiresAt: sooner,
      });
      expect(closer.ok && closer.changed).toBe(true);
      expect((await rowOf(s.target.id)).expiresAt).toEqual(sooner);
      const later = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        expiresAt: inHours(8),
      });
      expect(!later.ok && later.error).toMatchObject({
        code: "invalid_key_expiry",
        field: "expiresAt",
      });
      expect((await rowOf(s.target.id)).expiresAt).toEqual(sooner);
    });

    it("writes nothing and logs nothing when the stop time is the same", async () => {
      const s = await setup();
      const stop = inHours(6);
      await changeKeyAs(db, s.manager.caller, { keyId: s.target.id, expiresAt: stop });
      const again = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        expiresAt: stop,
      });
      expect(again.ok && again.changed).toBe(false);
      expect(await logOf(s.accountId, "api_key.expiry_set")).toHaveLength(1);
    });

    it("refuses a time that has passed", async () => {
      const s = await setup();
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        expiresAt: new Date(Date.now() - 1000),
      });
      expect(!result.ok && result.error).toMatchObject({
        code: "invalid_key_expiry",
        field: "expiresAt",
      });
      expect((await rowOf(s.target.id)).expiresAt).toBeNull();
    });

    it("changes the name and the stop time in one call, with two log entries", async () => {
      const s = await setup();
      const stop = inHours(3);
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "Both",
        expiresAt: stop,
      });
      expect(result.ok && result.changed).toBe(true);
      const row = await rowOf(s.target.id);
      expect(row.name).toBe("Both");
      expect(row.expiresAt).toEqual(stop);
      expect(await logOf(s.accountId, "api_key.renamed")).toHaveLength(1);
      expect(await logOf(s.accountId, "api_key.expiry_set")).toHaveLength(1);
    });

    it("changes nothing when one of the two fields is wrong", async () => {
      const s = await setup();
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "Good name",
        expiresAt: new Date(Date.now() - 1000),
      });
      expect(!result.ok && result.error.code).toBe("invalid_key_expiry");
      const bad = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "",
        expiresAt: inHours(2),
      });
      expect(!bad.ok && bad.error.code).toBe("invalid_key_name");
      const row = await rowOf(s.target.id);
      expect(row.name).toBe("Target key");
      expect(row.expiresAt).toBeNull();
    });

    it("refuses a revoked key and a key that has already stopped", async () => {
      const s = await setup();
      await revokeKeyAs(db, s.manager.caller, { keyId: s.target.id });
      const revoked = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "After",
      });
      expect(!revoked.ok && revoked.error).toMatchObject({ code: "key_not_active", field: "id" });
      expect((await rowOf(s.target.id)).name).toBe("Target key");

      const gone = await makeKey(s.accountId, ["emails:read"], { name: "Gone" });
      await db
        .update(apiKeys)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(apiKeys.id, gone.id));
      const expired = await changeKeyAs(db, s.manager.caller, { keyId: gone.id, name: "After" });
      expect(!expired.ok && expired.error.code).toBe("key_not_active");
      expect((await rowOf(gone.id)).name).toBe("Gone");
    });

    it("lets a key change a paused key, and does not resume it", async () => {
      const s = await setup();
      await pauseKeyAs(db, s.manager.caller, { keyId: s.target.id });
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "Paused but renamed",
      });
      expect(result.ok && result.changed).toBe(true);
      const row = await rowOf(s.target.id);
      expect(row.name).toBe("Paused but renamed");
      expect(row.pausedAt).not.toBeNull();
    });

    it("lets a key change itself", async () => {
      const s = await setup();
      const stop = inHours(1);
      const result = await changeKeyAs(db, s.manager.caller, {
        keyId: s.manager.id,
        name: "Me",
        expiresAt: stop,
      });
      expect(result.ok && result.key.name).toBe("Me");
      expect((await rowOf(s.manager.id)).expiresAt).toEqual(stop);
    });

    it("changes only the name and the stop time of the one key, and nothing else in the database", async () => {
      const s = await setup();
      const bystander = await makeKey(s.accountId, ["emails:read"], { name: "Bystander" });
      const before = await rowOf(s.target.id);
      const bystanderBefore = await rowOf(bystander.id);
      await changeKeyAs(db, s.manager.caller, {
        keyId: s.target.id,
        name: "Renamed",
        expiresAt: inHours(2),
      });
      const after = await rowOf(s.target.id);
      expect({ ...after, name: before.name, expiresAt: before.expiresAt }).toEqual(before);
      expect(await rowOf(bystander.id)).toEqual(bystanderBefore);
    });

    it("counts toward the daily limit of the calling key, and is refused when it is reached", async () => {
      const s = await setup({ managerLimit: 1 });
      const first = await changeKeyAs(db, s.manager.caller, { keyId: s.target.id, name: "One" });
      expect(first.ok && first.changed).toBe(true);
      const second = await changeKeyAs(db, s.manager.caller, { keyId: s.target.id, name: "Two" });
      expect(!second.ok && second.error.code).toBe("key_limit_reached");
      expect((await rowOf(s.target.id)).name).toBe("One");
    });

    it("moves a stop time to the earlier time when two calls arrive together", async () => {
      const s = await setup();
      const early = inHours(2);
      const late = inHours(9);
      await Promise.all([
        changeKeyAs(db, s.manager.caller, { keyId: s.target.id, expiresAt: late }),
        changeKeyAs(db, s.manager.caller, { keyId: s.target.id, expiresAt: early }),
      ]);
      expect((await rowOf(s.target.id)).expiresAt).toEqual(early);
    });

    it("never writes the secret or the hash of any key into the log", async () => {
      const s = await setup();
      await changeKeyAs(db, s.manager.caller, { keyId: s.target.id, name: "Safe" });
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      const row = await rowOf(s.target.id);
      const text = JSON.stringify(entries);
      expect(text).not.toContain(s.target.secret);
      expect(text).not.toContain(s.manager.secret);
      expect(text).not.toContain(row.keyHash);
    });
  });
});
