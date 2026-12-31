import { accounts, activityLogEntries, createDb, eq, streamPauses } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { liftPauseAs } from "./lift-stream-pause.js";
import { pauseStream } from "./pause-stream.js";
import { PERSON_ROLES, type PersonCaller, type PersonRole } from "./person-caller.js";

// Lifting one pause by its ID (D-140), with a real Postgres. Run `pnpm db:migrate:local`, then
// `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("liftPauseAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Lift By Id ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const person = (accountId: string, role: PersonRole = "owner"): PersonCaller => ({
    kind: "person",
    accountId,
    userId: `usr_example${role}`,
    role,
  });
  const key = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["emails:send"],
  });
  const pause = async (accountId: string, stream: "transactional" | "marketing" = "marketing") => {
    const made = await pauseStream(db, {
      accountId,
      actor: { type: "system" },
      stream,
      reason: "bounce_rate",
    });
    if (!made.pauseId) throw new Error("Setup failed.");
    return made.pauseId;
  };
  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it.each(["owner", "admin"] as const)(
    "lets an %s lift the pause and answers with it",
    async (role) => {
      const accountId = await makeAccount();
      const pauseId = await pause(accountId);
      const result = await liftPauseAs(db, person(accountId, role), { pauseId });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        pause: { id: pauseId, stream: "marketing", reason: "bounce_rate" },
      });
      if (!result.ok) throw new Error("Not reached.");
      expect(result.pause.liftedAt).toBeInstanceOf(Date);
      const [row] = await pausesOf(accountId);
      expect(row?.liftedAt).not.toBeNull();
      expect(result.pause.liftedAt?.getTime()).toBe(row?.liftedAt?.getTime());
    },
  );

  it.each(["developer", "marketer"] as const)(
    "refuses a %s and leaves the pause on",
    async (role) => {
      const accountId = await makeAccount();
      const pauseId = await pause(accountId);
      const result = await liftPauseAs(db, person(accountId, role), { pauseId });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect((await pausesOf(accountId))[0]?.liftedAt).toBeNull();
      expect(await logOf(accountId)).toHaveLength(1);
    },
  );

  it("refuses a key, and gives it no hint about which pauses exist", async () => {
    const accountId = await makeAccount();
    const pauseId = await pause(accountId);
    for (const id of [pauseId, `pau_${"a".repeat(24)}`, "nonsense"]) {
      const result = await liftPauseAs(db, key(accountId), { pauseId: id });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
    }
    expect((await pausesOf(accountId))[0]?.liftedAt).toBeNull();
  });

  it("refuses a role that is not one of ours", async () => {
    const accountId = await makeAccount();
    const pauseId = await pause(accountId);
    const odd = { ...person(accountId), role: "guest" } as unknown as PersonCaller;
    expect(await liftPauseAs(db, odd, { pauseId })).toMatchObject({
      ok: false,
      error: { code: "missing_role" },
    });
  });

  it("checks the role before the ID, so a marketer learns nothing about IDs", async () => {
    const accountId = await makeAccount();
    const real = await pause(accountId);
    const a = await liftPauseAs(db, person(accountId, "marketer"), { pauseId: real });
    const b = await liftPauseAs(db, person(accountId, "marketer"), {
      pauseId: `pau_${"z".repeat(24)}`,
    });
    expect(a).toEqual(b);
  });

  it("gives another account's pause the same answer as one that does not exist, and changes nothing", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirPause = await pause(theirs);
    const other = await liftPauseAs(db, person(mine), { pauseId: theirPause });
    const missing = await liftPauseAs(db, person(mine), { pauseId: `pau_${"z".repeat(24)}` });
    const badShape = await liftPauseAs(db, person(mine), { pauseId: "nonsense" });
    expect(other).toMatchObject({ ok: false, error: { code: "pause_not_found", field: "id" } });
    expect(missing).toEqual(other);
    expect(badShape).toEqual(other);
    expect((await pausesOf(theirs))[0]?.liftedAt).toBeNull();
    expect(await logOf(mine)).toHaveLength(0);
  });

  it("lifts only the pause that it names, not the other stream", async () => {
    const accountId = await makeAccount();
    const marketing = await pause(accountId, "marketing");
    const transactional = await pause(accountId, "transactional");
    await liftPauseAs(db, person(accountId), { pauseId: marketing });
    const rows = await pausesOf(accountId);
    expect(rows.find((r) => r.id === marketing)?.liftedAt).not.toBeNull();
    expect(rows.find((r) => r.id === transactional)?.liftedAt).toBeNull();
  });

  it("does not lift a newer pause on the same stream when the named one was lifted already", async () => {
    const accountId = await makeAccount();
    const first = await pause(accountId);
    await liftPauseAs(db, person(accountId), { pauseId: first });
    const second = await pause(accountId);
    const again = await liftPauseAs(db, person(accountId), { pauseId: first });
    expect(again).toMatchObject({ ok: true, changed: false, pause: { id: first } });
    expect((await pausesOf(accountId)).find((r) => r.id === second)?.liftedAt).toBeNull();
  });

  it("writes one log entry with the person and the pause by ID, and is safe to repeat", async () => {
    const accountId = await makeAccount();
    const pauseId = await pause(accountId);
    const caller = person(accountId);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => liftPauseAs(db, caller, { pauseId })),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1);
    const lifts = (await logOf(accountId)).filter((e) => e.action === "stream.lifted.marketing");
    expect(lifts).toHaveLength(1);
    expect(lifts[0]).toMatchObject({
      actorType: "person",
      actorId: caller.userId,
      targetType: "stream_pause",
      targetId: pauseId,
    });
  });

  it("answers the same on a second call and the liftedAt does not move", async () => {
    const accountId = await makeAccount();
    const pauseId = await pause(accountId);
    const first = await liftPauseAs(db, person(accountId), { pauseId });
    const second = await liftPauseAs(db, person(accountId), { pauseId });
    if (!first.ok || !second.ok) throw new Error("Not reached.");
    expect(second.changed).toBe(false);
    expect(second.pause).toEqual(first.pause);
  });

  it("knows all four roles", () => {
    expect(PERSON_ROLES).toEqual(["owner", "admin", "developer", "marketer"]);
  });
});
