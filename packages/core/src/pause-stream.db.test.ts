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
import { pauseStream } from "./pause-stream.js";
import { sendTransactional } from "./send-transactional.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const actor = { type: "system" as const };

describe("pauseStream", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  // Each test gets its own account, so one pause never leaks into the next test.
  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Pause ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" });
    return account.id;
  }

  afterAll(async () => {
    // Remove only the rows these tests made, children first.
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

  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));
  const send = (accountId: string, extra: { idempotencyKey?: string } = {}) =>
    sendTransactional(
      db,
      {
        accountId,
        actor,
        from: "hello@verified.example.com",
        to: `recipient${++counter}@example.org`,
        subject: "Example subject",
        text: "Example body.",
        ...extra,
      },
      { bodies: makeMemoryBodyStore() },
    );

  it("saves a pause with its reason and logs it by ID", async () => {
    const a = await makeAccount();
    const result = await pauseStream(db, {
      accountId: a,
      actor: { type: "key", id: "key_example" },
      stream: "marketing",
      reason: "complaint_rate",
    });
    expect(result.alreadyPaused).toBe(false);
    expect(result.pauseId).toMatch(/^pau_[0-9A-Za-z]{24}$/);
    const rows = await pausesOf(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stream: "marketing",
      reason: "complaint_rate",
      liftedAt: null,
    });
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, result.pauseId));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      accountId: a,
      actorType: "key",
      actorId: "key_example",
      action: "stream.paused.marketing",
      targetType: "stream_pause",
    });
  });

  it("keeps the first pause and the first reason when called again", async () => {
    const a = await makeAccount();
    const first = await pauseStream(db, {
      accountId: a,
      actor,
      stream: "marketing",
      reason: "bounce_rate",
    });
    const second = await pauseStream(db, {
      accountId: a,
      actor,
      stream: "marketing",
      reason: "complaint_rate",
    });
    expect(second).toEqual({ pauseId: first.pauseId, alreadyPaused: true });
    const rows = await pausesOf(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe("bounce_rate");
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, a));
    expect(log).toHaveLength(1);
  });

  it("makes one pause when five calls arrive at once", async () => {
    const a = await makeAccount();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        pauseStream(db, { accountId: a, actor, stream: "marketing", reason: "ses_block" }),
      ),
    );
    expect(await pausesOf(a)).toHaveLength(1);
    expect(results.filter((r) => !r.alreadyPaused)).toHaveLength(1);
    expect(new Set(results.map((r) => r.pauseId)).size).toBe(1);
  });

  it("pauses each stream on its own", async () => {
    const a = await makeAccount();
    await pauseStream(db, { accountId: a, actor, stream: "marketing", reason: "bounce_rate" });
    await pauseStream(db, { accountId: a, actor, stream: "transactional", reason: "ses_block" });
    const rows = await pausesOf(a);
    expect(rows.map((r) => r.stream).sort()).toEqual(["marketing", "transactional"]);
  });

  it("does not touch another account", async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    await pauseStream(db, { accountId: a, actor, stream: "transactional", reason: "ses_block" });
    expect(await pausesOf(b)).toHaveLength(0);
    expect((await send(b)).ok).toBe(true);
  });

  describe("transactional sending", () => {
    it("is never stopped by a marketing pause", async () => {
      const a = await makeAccount();
      await pauseStream(db, {
        accountId: a,
        actor,
        stream: "marketing",
        reason: "complaint_rate",
      });
      const result = await send(a);
      expect(result.ok).toBe(true);
    });

    it("is stopped by its own pause, and says so", async () => {
      const a = await makeAccount();
      await pauseStream(db, { accountId: a, actor, stream: "transactional", reason: "ses_block" });
      const result = await send(a);
      expect(result).toMatchObject({ ok: false, error: { code: "stream_paused" } });
      // Nothing was saved for the refused send.
      const saved = await db.select().from(messages).where(eq(messages.accountId, a));
      expect(saved).toHaveLength(0);
      const made = await db.select().from(contacts).where(eq(contacts.accountId, a));
      expect(made).toHaveLength(0);
    });

    it("still answers a repeat of a send that was accepted before the pause", async () => {
      const a = await makeAccount();
      const first = await send(a, { idempotencyKey: "key-before-pause" });
      expect(first.ok).toBe(true);
      await pauseStream(db, { accountId: a, actor, stream: "transactional", reason: "ses_block" });
      // The repeat uses the same key and the same address as the first send.
      const [message] = await db.select().from(messages).where(eq(messages.accountId, a));
      const [contact] = await db.select().from(contacts).where(eq(contacts.accountId, a));
      if (!message || !contact) throw new Error("Setup failed.");
      const repeat = await sendTransactional(
        db,
        {
          accountId: a,
          actor,
          from: "hello@verified.example.com",
          to: contact.email,
          subject: "Example subject",
          text: "Example body.",
          idempotencyKey: "key-before-pause",
        },
        { bodies: makeMemoryBodyStore() },
      );
      expect(repeat).toMatchObject({ ok: true, duplicate: true, messageId: message.id });
    });

    it("works again when the pause is lifted, and a new pause can follow", async () => {
      const a = await makeAccount();
      await pauseStream(db, { accountId: a, actor, stream: "transactional", reason: "ses_block" });
      expect((await send(a)).ok).toBe(false);
      // Lifting has no function yet. This stands in for the approved lift.
      await db
        .update(streamPauses)
        .set({ liftedAt: new Date() })
        .where(and(eq(streamPauses.accountId, a), eq(streamPauses.stream, "transactional")));
      expect((await send(a)).ok).toBe(true);
      const again = await pauseStream(db, {
        accountId: a,
        actor,
        stream: "transactional",
        reason: "bounce_rate",
      });
      expect(again.alreadyPaused).toBe(false);
      expect(await pausesOf(a)).toHaveLength(2);
      expect((await send(a)).ok).toBe(false);
    });
  });
});
