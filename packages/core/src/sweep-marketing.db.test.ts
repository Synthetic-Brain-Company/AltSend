import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  messages,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { failStuckClaims, findStaleQueuedMessages } from "./sweep-queued.js";

// The sweep for the marketing stream (D-106). Needs a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MINUTE = 60_000;
const NOW = new Date("2026-12-29T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("the sweep for the marketing stream", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let accountId = "";
  let domainId = "";
  let contactId = "";
  const run = Math.random().toString(36).slice(2, 10);

  const make = async (
    stream: "transactional" | "marketing",
    changes: Partial<typeof messages.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId,
        stream,
        fromAddress: "news@example.com",
        subject: "Example",
        createdAt: ago(60 * MINUTE),
        ...changes,
      })
      .returning({ id: messages.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  };
  const rowOf = async (id: string) =>
    (await db.select().from(messages).where(eq(messages.id, id)))[0];
  const stale = async (stream?: "transactional" | "marketing") =>
    (
      await findStaleQueuedMessages(db, {
        olderThan: ago(15 * MINUTE),
        limit: 1000,
        ...(stream === undefined ? {} : { stream }),
      })
    )
      .filter((entry) => entry.accountId === accountId)
      .map((entry) => entry.messageId);

  beforeAll(async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: "Example Marketing Sweep" })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountId = account.id;
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `sweep-${run}.example.com`, status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `sweep-${run}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    domainId = domain.id;
    contactId = contact.id;
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("finds a stale marketing message only when it is asked for the marketing stream", async () => {
    const marketing = await make("marketing");
    const transactional = await make("transactional");
    expect(await stale("marketing")).toEqual([marketing]);
    expect(await stale("transactional")).toEqual([transactional]);
    // Without a stream, the sweep is transactional, as it always was.
    expect(await stale()).toEqual([transactional]);
    await db.delete(messages).where(eq(messages.accountId, accountId));
  });

  it("leaves out a marketing message that is new, claimed, not queued or queued a short time ago", async () => {
    await make("marketing", { createdAt: ago(5 * MINUTE) });
    await make("marketing", { sendingStartedAt: ago(30 * MINUTE) });
    await make("marketing", { status: "sent" });
    await make("marketing", { lastQueuedAt: ago(5 * MINUTE) });
    const old = await make("marketing", { lastQueuedAt: ago(30 * MINUTE) });
    expect(await stale("marketing")).toEqual([old]);
    await db.delete(messages).where(eq(messages.accountId, accountId));
  });

  it("fails a stuck marketing claim only when it is asked for the marketing stream", async () => {
    const stuckMarketing = await make("marketing", { sendingStartedAt: ago(60 * MINUTE) });
    const stuckTransactional = await make("transactional", { sendingStartedAt: ago(60 * MINUTE) });

    const none = await failStuckClaims(db, { olderThan: ago(15 * MINUTE), limit: 1000 });
    expect(none.map((entry) => entry.messageId)).not.toContain(stuckMarketing);
    expect((await rowOf(stuckMarketing))?.status).toBe("queued");
    // The call above was the default one and failed the transactional message. That is what it does.
    expect((await rowOf(stuckTransactional))?.status).toBe("failed");

    const failed = await failStuckClaims(db, {
      olderThan: ago(15 * MINUTE),
      limit: 1000,
      stream: "marketing",
    });
    expect(failed.filter((entry) => entry.accountId === accountId)).toEqual([
      { accountId, messageId: stuckMarketing },
    ]);
    expect(await rowOf(stuckMarketing)).toMatchObject({
      status: "failed",
      failureCode: "outcome_unknown",
    });
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, stuckMarketing));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "message.failed", actorType: "system" });
  });
});
