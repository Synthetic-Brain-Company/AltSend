import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { liftStreamPause } from "./lift-stream-pause.js";
import { pauseStream } from "./pause-stream.js";
import { PERSON_ROLES, type PersonCaller, type PersonRole } from "./person-caller.js";
import { sendTransactional } from "./send-transactional.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("liftStreamPause", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Lift ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" });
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
  const system = { type: "system" as const };

  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const sendReset = (accountId: string, to: string) =>
    sendTransactional(
      db,
      {
        accountId,
        actor: system,
        from: "hello@verified.example.com",
        to,
        subject: "Reset your password",
        text: "Use this link to reset it.",
      },
      { bodies: makeMemoryBodyStore() },
    );

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("who may lift", () => {
    it.each(["owner", "admin"] as const)("lets an %s lift the pause", async (role) => {
      const accountId = await makeAccount();
      const paused = await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });
      const before = Date.now();

      const result = await liftStreamPause(db, person(accountId, role), {
        stream: "transactional",
      });

      expect(result).toEqual({ ok: true, lifted: true, pauseId: paused.pauseId });
      const [row] = await pausesOf(accountId);
      expect(row?.liftedAt).not.toBeNull();
      expect(row?.liftedAt?.getTime() ?? 0).toBeGreaterThanOrEqual(before - 1000);
      expect(row?.liftedAt?.getTime() ?? Number.MAX_SAFE_INTEGER).toBeLessThanOrEqual(
        Date.now() + 1000,
      );
    });

    it.each(["developer", "marketer"] as const)(
      "refuses a %s and leaves the pause in place",
      async (role) => {
        const accountId = await makeAccount();
        await pauseStream(db, {
          accountId,
          actor: system,
          stream: "transactional",
          reason: "bounce_rate",
        });
        const logBefore = (await logOf(accountId)).length;

        const result = await liftStreamPause(db, person(accountId, role), {
          stream: "transactional",
        });

        expect(result).toEqual({
          ok: false,
          error: {
            code: "missing_role",
            message: "Only an owner or an admin can lift a pause. Ask one of them to do it.",
          },
        });
        expect((await pausesOf(accountId))[0]?.liftedAt).toBeNull();
        expect(await logOf(accountId)).toHaveLength(logBefore);
      },
    );

    it("refuses an agent key, even one with every scope", async () => {
      const accountId = await makeAccount();
      await pauseStream(db, {
        accountId,
        actor: system,
        stream: "marketing",
        reason: "complaint_rate",
      });
      const result = await liftStreamPause(db, key(accountId), { stream: "marketing" });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect((await pausesOf(accountId))[0]?.liftedAt).toBeNull();
    });

    it("refuses a role that it does not know, and a caller of an unknown kind", async () => {
      const accountId = await makeAccount();
      await pauseStream(db, {
        accountId,
        actor: system,
        stream: "marketing",
        reason: "complaint_rate",
      });
      const unknownRole = { ...person(accountId), role: "superuser" } as unknown as PersonCaller;
      const unknownKind = { ...person(accountId), kind: "agent" } as unknown as PersonCaller;
      for (const caller of [unknownRole, unknownKind]) {
        expect(await liftStreamPause(db, caller, { stream: "marketing" })).toMatchObject({
          ok: false,
          error: { code: "missing_role" },
        });
      }
      expect((await pausesOf(accountId))[0]?.liftedAt).toBeNull();
    });

    it("allows exactly the owner and the admin among the known roles", async () => {
      const allowed: string[] = [];
      for (const role of PERSON_ROLES) {
        const accountId = await makeAccount();
        await pauseStream(db, {
          accountId,
          actor: system,
          stream: "transactional",
          reason: "bounce_rate",
        });
        const result = await liftStreamPause(db, person(accountId, role), {
          stream: "transactional",
        });
        if (result.ok) allowed.push(role);
      }
      expect(allowed).toEqual(["owner", "admin"]);
    });
  });

  describe("what a lift does", () => {
    it("logs it by ID with the person as the actor, and no address", async () => {
      const accountId = await makeAccount();
      const paused = await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "complaint_rate",
      });
      await liftStreamPause(db, person(accountId), { stream: "transactional" });

      const lifted = (await logOf(accountId)).filter(
        (entry) => entry.action === "stream.lifted.transactional",
      );
      expect(lifted).toHaveLength(1);
      expect(lifted[0]).toMatchObject({
        actorType: "person",
        actorId: "usr_exampleowner",
        targetType: "stream_pause",
        targetId: paused.pauseId,
      });
    });

    it("keeps the lifted pause as history, and a later pause is a new row", async () => {
      const accountId = await makeAccount();
      const first = await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });
      await liftStreamPause(db, person(accountId), { stream: "transactional" });
      const second = await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "complaint_rate",
      });

      expect(second.alreadyPaused).toBe(false);
      expect(second.pauseId).not.toBe(first.pauseId);
      const rows = await pausesOf(accountId);
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.id === first.pauseId)?.liftedAt).not.toBeNull();
      expect(rows.find((row) => row.id === second.pauseId)?.liftedAt).toBeNull();
    });

    it("lifts a pause of any reason, including an SES block", async () => {
      for (const reason of ["bounce_rate", "complaint_rate", "ses_block"] as const) {
        const accountId = await makeAccount();
        await pauseStream(db, { accountId, actor: system, stream: "marketing", reason });
        const result = await liftStreamPause(db, person(accountId), { stream: "marketing" });
        expect(result).toMatchObject({ ok: true, lifted: true });
      }
    });

    it("lifts only the stream it names", async () => {
      const accountId = await makeAccount();
      await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });
      await pauseStream(db, {
        accountId,
        actor: system,
        stream: "marketing",
        reason: "complaint_rate",
      });

      await liftStreamPause(db, person(accountId), { stream: "marketing" });

      const rows = await pausesOf(accountId);
      expect(rows.find((row) => row.stream === "marketing")?.liftedAt).not.toBeNull();
      expect(rows.find((row) => row.stream === "transactional")?.liftedAt).toBeNull();
    });

    it("never touches the pause of another account", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      await pauseStream(db, {
        accountId: theirs,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });

      const result = await liftStreamPause(db, person(mine), { stream: "transactional" });

      expect(result).toEqual({ ok: true, lifted: false, pauseId: null });
      expect((await pausesOf(theirs))[0]?.liftedAt).toBeNull();
      expect(await logOf(theirs)).toHaveLength(1);
    });

    it("says it lifted nothing when the stream is not paused, and logs nothing", async () => {
      const accountId = await makeAccount();
      const result = await liftStreamPause(db, person(accountId), { stream: "transactional" });
      expect(result).toEqual({ ok: true, lifted: false, pauseId: null });
      expect(await logOf(accountId)).toEqual([]);
    });

    it("is safe to repeat: the second call lifts nothing and logs nothing more", async () => {
      const accountId = await makeAccount();
      const paused = await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });
      const first = await liftStreamPause(db, person(accountId), { stream: "transactional" });
      const liftedAt = (await pausesOf(accountId))[0]?.liftedAt;
      const second = await liftStreamPause(db, person(accountId), { stream: "transactional" });

      expect(first).toEqual({ ok: true, lifted: true, pauseId: paused.pauseId });
      expect(second).toEqual({ ok: true, lifted: false, pauseId: null });
      // The first lift time stays.
      expect((await pausesOf(accountId))[0]?.liftedAt).toEqual(liftedAt);
      expect(
        (await logOf(accountId)).filter((entry) => entry.action.startsWith("stream.lifted")),
      ).toHaveLength(1);
    });

    it("makes one lift and one log entry when five calls arrive at once", async () => {
      const accountId = await makeAccount();
      await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          liftStreamPause(db, person(accountId), { stream: "transactional" }),
        ),
      );
      expect(results.filter((result) => result.ok && result.lifted)).toHaveLength(1);
      expect(results.every((result) => result.ok)).toBe(true);
      expect(
        (await logOf(accountId)).filter((entry) => entry.action.startsWith("stream.lifted")),
      ).toHaveLength(1);
    });
  });

  describe("sending after a lift", () => {
    it("refuses a transactional send while paused, and accepts it after the lift", async () => {
      const accountId = await makeAccount();
      await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });

      const held = await sendReset(accountId, "reader1@example.org");
      expect(held).toMatchObject({ ok: false, error: { code: "stream_paused" } });

      await liftStreamPause(db, person(accountId), { stream: "transactional" });

      const sent = await sendReset(accountId, "reader1@example.org");
      expect(sent.ok).toBe(true);
    });

    it("does not let a marketing lift open the transactional stream", async () => {
      const accountId = await makeAccount();
      await pauseStream(db, {
        accountId,
        actor: system,
        stream: "transactional",
        reason: "bounce_rate",
      });
      await liftStreamPause(db, person(accountId), { stream: "marketing" });
      expect(await sendReset(accountId, "reader2@example.org")).toMatchObject({
        ok: false,
        error: { code: "stream_paused" },
      });
    });
  });

  it("leaves other accounts' rows alone while it runs", async () => {
    // A guard for the query: it must always be scoped by account and stream.
    const mine = await makeAccount();
    const theirs = await makeAccount();
    for (const accountId of [mine, theirs]) {
      for (const stream of ["transactional", "marketing"] as const) {
        await pauseStream(db, { accountId, actor: system, stream, reason: "bounce_rate" });
      }
    }
    await liftStreamPause(db, person(mine), { stream: "transactional" });
    const active = await db
      .select()
      .from(streamPauses)
      .where(and(eq(streamPauses.accountId, theirs)));
    expect(active.every((row) => row.liftedAt === null)).toBe(true);
    expect((await pausesOf(mine)).filter((row) => row.liftedAt === null)).toHaveLength(1);
  });
});
