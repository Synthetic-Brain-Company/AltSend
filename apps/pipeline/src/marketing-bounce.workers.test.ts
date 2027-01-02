import { env } from "cloudflare:workers";
import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  senderIdentities,
  streamPauses,
} from "@altsend/db";
import { afterAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";
import type { Job } from "./queue-handler.js";

// The bounce rule for one broadcast (D-151), run the way the timer runs it, through `scheduled`, in
// the real Cloudflare runtime with a real Postgres through a Hyperdrive binding. The rates come
// from `packages/safeguards`: 4% hard bounces, and at least 200 emails behind the rate. Needs a
// migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  SWEEP_MIN_AGE_MS: "900000",
  SWEEP_BATCH_SIZE: "500",
  STUCK_CLAIM_MIN_AGE_MS: "900000",
  AUTO_PAUSE_LOOKBACK_MS: "900000",
};

const MINUTE = 60_000;

type Recorded = { batches: Job[][] };

function makeEnv(recorded: Recorded) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: {
      send: async () => {},
      sendBatch: async (list: { body: Job }[]) => {
        recorded.batches.push(list.map((entry) => entry.body));
      },
    },
    ...settings,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}

const runTimer = () => worker.scheduled({} as ScheduledController, makeEnv({ batches: [] }));

describe("the auto-pause job and a bad broadcast", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let eventCounter = 0;
  let contactCounter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Bad Broadcast ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: "news@verified.example.com",
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id, senderId: sender.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  // One broadcast with `emails` emails that SES took a minute ago, and a hard bounce for the first
  // `hardBounces` of them.
  async function addBroadcast(setup: Setup, emails: number, hardBounces: number) {
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId: setup.accountId,
        name: "December news",
        senderId: setup.senderId,
        subject: "Example subject",
        bodyText: "Hello. Here is the news.",
        status: "sending",
      })
      .returning({ id: broadcasts.id });
    if (!broadcast) throw new Error("Setup failed.");
    const contactRows = await db
      .insert(contacts)
      .values(
        Array.from({ length: emails }, () => ({
          accountId: setup.accountId,
          email: `reader${++contactCounter}@example.org`,
        })),
      )
      .returning({ id: contacts.id });
    const at = new Date(Date.now() - MINUTE);
    const rows = await db
      .insert(messages)
      .values(
        contactRows.map((contact) => ({
          accountId: setup.accountId,
          domainId: setup.domainId,
          contactId: contact.id,
          stream: "marketing" as const,
          broadcastId: broadcast.id,
          fromAddress: "news@verified.example.com",
          subject: "Example subject",
          status: "sent" as const,
          sentAt: at,
          createdAt: at,
        })),
      )
      .returning({ id: messages.id });
    const bounced = rows.slice(0, hardBounces);
    if (bounced.length > 0) {
      await db.insert(emailEvents).values(
        bounced.map((row) => ({
          accountId: setup.accountId,
          messageId: row.id,
          type: "hard_bounce" as const,
          sourceEventId: `marketing-bounce-worker-${++eventCounter}`,
          occurredAt: at,
          createdAt: at,
        })),
      );
    }
    return broadcast.id;
  }

  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("pauses the marketing stream when one broadcast has 4% hard bounces, and logs it", async () => {
    const setup = await makeAccount();
    await addBroadcast(setup, 200, 8);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await runTimer();

    const pauses = await pausesOf(setup.accountId);
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toMatchObject({ stream: "marketing", reason: "bounce_rate", liftedAt: null });
    // The activity log names the pause by ID, and the actor is the system.
    expect(await logOf(setup.accountId)).toMatchObject([
      {
        action: "stream.paused.marketing",
        actorType: "system",
        targetType: "stream_pause",
        targetId: pauses[0]?.id,
      },
    ]);
    // Nothing in the log lines names this account.
    expect(JSON.stringify(log.mock.calls)).not.toContain(setup.accountId);
    log.mockRestore();
  });

  it("does not pause just under the limit: 7 hard bounces in 200 emails is 3.5%", async () => {
    const setup = await makeAccount();
    await addBroadcast(setup, 200, 7);
    await runTimer();
    expect(await pausesOf(setup.accountId)).toHaveLength(0);
  });

  it("does not pause a broadcast with fewer than 200 emails, even when all of them bounced", async () => {
    const setup = await makeAccount();
    await addBroadcast(setup, 199, 199);
    await runTimer();
    expect(await pausesOf(setup.accountId)).toHaveLength(0);
  });

  it("judges each broadcast alone: a clean big one does not hide a bad one", async () => {
    const setup = await makeAccount();
    await addBroadcast(setup, 1000, 0);
    await addBroadcast(setup, 200, 20);
    await runTimer();
    expect((await pausesOf(setup.accountId)).map((pause) => pause.stream)).toEqual(["marketing"]);
  });

  it("leaves the transactional stream running", async () => {
    const setup = await makeAccount();
    await addBroadcast(setup, 200, 100);
    await runTimer();
    const pauses = await pausesOf(setup.accountId);
    expect(pauses.map((pause) => pause.stream)).toEqual(["marketing"]);
  });

  it("does not pause twice when the timer runs again", async () => {
    const setup = await makeAccount();
    await addBroadcast(setup, 200, 100);
    await runTimer();
    await runTimer();
    expect(await pausesOf(setup.accountId)).toHaveLength(1);
    const entries = (await logOf(setup.accountId)).filter((entry) =>
      entry.action.startsWith("stream.paused."),
    );
    expect(entries).toHaveLength(1);
  });
});
