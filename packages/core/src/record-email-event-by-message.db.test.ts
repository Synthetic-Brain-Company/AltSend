import {
  accounts,
  activityLogEntries,
  and,
  consents,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordEmailEventByMessageId } from "./record-email-event-by-message.js";
import { sendTransactional } from "./send-transactional.js";
import type { SesEventJob } from "./ses-event-job.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("recordEmailEventByMessageId", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example By Message A" }, { name: "Example By Message B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await db.insert(domains).values([
      { accountId: a, name: "verified.example.com", status: "verified" },
      { accountId: b, name: "verified.example.com", status: "verified" },
    ]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  async function makeMessage(accountId: string) {
    const address = `recipient${++counter}@example.org`;
    const sent = await sendTransactional(
      db,
      {
        accountId,
        actor: { type: "system" },
        from: "hello@verified.example.com",
        to: address,
        subject: "Example subject",
        text: "Example body.",
      },
      { bodies: makeMemoryBodyStore() },
    );
    if (!sent.ok) throw new Error("Setup failed.");
    return { messageId: sent.messageId, address };
  }
  const jobFor = (messageId: string, over: Partial<SesEventJob> = {}): SesEventJob => ({
    messageId,
    type: "delivered",
    sourceEventId: `ses:delivered:${messageId}`,
    occurredAt: "2026-12-23T12:00:00Z",
    ...over,
  });
  const statusOf = async (messageId: string) =>
    (await db.select().from(messages).where(eq(messages.id, messageId)))[0]?.status;
  const eventsFor = (messageId: string) =>
    db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId));
  const suppressionFor = (accountId: string, address: string) =>
    db
      .select()
      .from(suppressions)
      .where(and(eq(suppressions.accountId, accountId), eq(suppressions.email, address)));

  it("finds the account from the message ID alone and saves the event under it", async () => {
    const mine = await makeMessage(a);
    const other = await makeMessage(b);

    const result = await recordEmailEventByMessageId(db, jobFor(mine.messageId));

    expect(result).toMatchObject({ ok: true, duplicate: false });
    expect(await statusOf(mine.messageId)).toBe("delivered");
    const [event] = await eventsFor(mine.messageId);
    expect(event).toMatchObject({ accountId: a, type: "delivered" });
    expect(event?.occurredAt).toEqual(new Date("2026-12-23T12:00:00Z"));
    // The other account's message is not touched.
    expect(await statusOf(other.messageId)).toBe("queued");
    expect(await eventsFor(other.messageId)).toEqual([]);
  });

  it("uses the account that owns the message, for a message of the second account", async () => {
    const other = await makeMessage(b);
    await recordEmailEventByMessageId(db, jobFor(other.messageId));
    expect((await eventsFor(other.messageId))[0]?.accountId).toBe(b);
  });

  it("suppresses the address from our own contact row after a hard bounce", async () => {
    const message = await makeMessage(a);
    const result = await recordEmailEventByMessageId(
      db,
      jobFor(message.messageId, {
        type: "hard_bounce",
        sourceEventId: `ses:hard_bounce:${message.messageId}`,
      }),
    );
    expect(result.ok).toBe(true);
    expect(await statusOf(message.messageId)).toBe("bounced");
    const rows = await suppressionFor(a, message.address);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "bounce", scope: "all" });
  });

  it("suppresses after a complaint, and does not after a soft bounce", async () => {
    const complained = await makeMessage(a);
    await recordEmailEventByMessageId(
      db,
      jobFor(complained.messageId, {
        type: "complaint",
        sourceEventId: `ses:complaint:${complained.messageId}`,
      }),
    );
    expect(await statusOf(complained.messageId)).toBe("complained");
    expect((await suppressionFor(a, complained.address))[0]?.reason).toBe("complaint");

    const soft = await makeMessage(a);
    await recordEmailEventByMessageId(
      db,
      jobFor(soft.messageId, {
        type: "soft_bounce",
        sourceEventId: `ses:soft_bounce:${soft.messageId}`,
      }),
    );
    expect(await suppressionFor(a, soft.address)).toEqual([]);
  });

  it("answers message_not_found for a message that does not exist, and saves nothing", async () => {
    const result = await recordEmailEventByMessageId(db, jobFor("msg_doesnotexist000000000000"));
    expect(result).toEqual({
      ok: false,
      error: {
        code: "message_not_found",
        message: "We have no message with this ID.",
        field: "messageId",
      },
    });
    expect(await eventsFor("msg_doesnotexist000000000000")).toEqual([]);
  });

  it("is safe to repeat: the same news twice is one event", async () => {
    const message = await makeMessage(a);
    const job = jobFor(message.messageId);
    const first = await recordEmailEventByMessageId(db, job);
    const second = await recordEmailEventByMessageId(db, job);
    expect(first).toMatchObject({ ok: true, duplicate: false });
    expect(second).toMatchObject({ ok: true, duplicate: true });
    expect(await eventsFor(message.messageId)).toHaveLength(1);
  });

  it("passes on an event that is not valid", async () => {
    const message = await makeMessage(a);
    const result = await recordEmailEventByMessageId(
      db,
      jobFor(message.messageId, { sourceEventId: "  " }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_event" } });
  });
});
