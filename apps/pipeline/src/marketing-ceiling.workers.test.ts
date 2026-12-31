import { env } from "cloudflare:workers";
import {
  authenticateApiKey,
  createApiKey,
  createBroadcastDraftAs,
  decideApprovalAs,
  requestBroadcastSendAs,
  scheduleBroadcastAs,
} from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  senderIdentities,
  streamPauses,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The marketing ceiling in the scheduled send, started by the timer, in the real Cloudflare
// runtime with a real Postgres (D-131). SES is not called: the queue is a fake that only records what it was given. Needs a
// migrated Postgres: set DATABASE_URL.

const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  SES_BLOCK_ERROR_TYPES: "AccountSuspendedException,SendingPausedException",
  SWEEP_MIN_AGE_MS: "900000",
  SWEEP_BATCH_SIZE: "500",
  STUCK_CLAIM_MIN_AGE_MS: "900000",
  AUTO_PAUSE_LOOKBACK_MS: "900000",
};
const HOUR = 60 * 60 * 1000;
const on = { SCHEDULED_SEND_MAX_LATE_HOURS: "24", SCHEDULED_SEND_BATCH_SIZE: "1000" };

type Job = { accountId: string; messageId: string };

function makeQueues(options: { marketingFails?: boolean } = {}) {
  const marketing: Job[][] = [];
  const transactional: { body: Job }[][] = [];
  return {
    marketing,
    transactional,
    MARKETING_QUEUE: {
      send: async () => {},
      sendBatch: async (batch: { body: Job }[]) => {
        if (options.marketingFails) throw new Error("The line is down.");
        marketing.push(batch.map((item) => item.body));
      },
    },
    TRANSACTIONAL_QUEUE: {
      send: async () => {},
      sendBatch: async (batch: { body: Job }[]) => {
        transactional.push(batch);
      },
    },
  };
}

function makeEnv(
  queues: ReturnType<typeof makeQueues>,
  extra: Record<string, string | undefined> = on,
) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    MARKETING_QUEUE: queues.MARKETING_QUEUE,
    TRANSACTIONAL_QUEUE: queues.TRANSACTIONAL_QUEUE,
    ...settings,
    ...extra,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}
const timer = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the marketing ceiling in the scheduled send job", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const suffix = Math.random().toString(36).slice(2, 10);
  const accountIds: string[] = [];
  let counter = 0;

  // An account with a verified domain, a sender, a key that may send, and some people who opted in.
  async function setup(people: number) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Scheduled ${suffix} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `sc${counter}-${suffix}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const rows = Array.from({ length: people }, (_, index) => ({
      accountId: account.id,
      email: `p${index}-${counter}-${suffix}@example.org`,
      subscriptionStatus: "subscribed" as const,
    }));
    for (let start = 0; start < rows.length; start += 500) {
      await db.insert(contacts).values(rows.slice(start, start + 500));
    }
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes: ["broadcasts:write", "broadcasts:read", "broadcasts:send"],
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { accountId: account.id, sender, domain, key: auth.caller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  // A draft for a time that has not come, approved by a person and armed. Then its time is moved
  // into the past, as if the hours had gone by.
  async function armedAndDue(s: Setup, hoursAgo = 1) {
    const created = await createBroadcastDraftAs(db, s.key, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new",
      bodyText: "Hello.",
      scheduledFor: new Date(Date.now() + 2 * HOUR).toISOString(),
    });
    if (!created.ok) throw new Error(`Setup failed: ${created.error.code}`);
    const id = created.broadcast.id;
    const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: id });
    if (!asked.ok) throw new Error(`Setup failed: ${asked.error.code}`);
    const decided = await decideApprovalAs(
      db,
      { kind: "person", accountId: s.accountId, userId: "usr_exampleuser", role: "owner" },
      { approvalId: asked.approvalId, decision: "approve" },
    );
    if (!decided.ok) throw new Error(`Setup failed: ${decided.error.code}`);
    const armed = await scheduleBroadcastAs(db, s.key, { broadcastId: id });
    if (!armed.ok) throw new Error(`Setup failed: ${armed.error.code}`);
    await db
      .update(broadcasts)
      .set({ scheduledFor: new Date(Date.now() - hoursAgo * HOUR) })
      .where(eq(broadcasts.id, id));
    return id;
  }

  const emailsOf = (id: string) => db.select().from(messages).where(eq(messages.broadcastId, id));
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, id));
    if (!row) throw new Error("Missing.");
    return row;
  };

  afterAll(async () => {
    for (const accountId of accountIds) {
      await db.delete(messages).where(eq(messages.accountId, accountId));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, accountId));
      await db.delete(approvalRequests).where(eq(approvalRequests.accountId, accountId));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, accountId));
      await db.delete(contacts).where(eq(contacts.accountId, accountId));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, accountId));
      await db.delete(domains).where(eq(domains.accountId, accountId));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, accountId));
      await db.delete(accounts).where(eq(accounts.id, accountId));
    }
    await close();
  });

  // An email that was saved for a person earlier this month.
  async function earlier(s: Setup, email: string, howMany = 1) {
    const [contact] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.email, email));
    if (!contact) throw new Error("Setup failed.");
    await db.insert(messages).values(
      Array.from({ length: howMany }, () => ({
        accountId: s.accountId,
        domainId: s.domain.id,
        contactId: contact.id,
        stream: "marketing" as const,
        fromAddress: s.sender.fromEmail,
        subject: "Earlier",
        status: "sent" as const,
      })),
    );
    return contact.id;
  }
  const firstEmail = async (s: Setup) => {
    const [row] = await db
      .select({ email: contacts.email })
      .from(contacts)
      .where(eq(contacts.accountId, s.accountId))
      .orderBy(contacts.email);
    if (!row) throw new Error("Setup failed.");
    return row.email;
  };

  it("leaves out a person who got the ceiling this month, and sends to the others", async () => {
    const s = await setup(3);
    const over = await earlier(s, await firstEmail(s), 2);
    const id = await armedAndDue(s);
    const queues = makeQueues();
    await timer(makeEnv(queues, { ...on, MARKETING_CEILING_PER_MONTH: "2" }));
    const saved = await emailsOf(id);
    expect(saved).toHaveLength(2);
    expect(saved.map((m) => m.contactId)).not.toContain(over);
    expect(await rowOf(id)).toMatchObject({ status: "sending" });
    const jobs = queues.marketing.flat().filter((job) => job.accountId === s.accountId);
    expect(jobs.map((job) => job.messageId).sort()).toEqual(saved.map((m) => m.id).sort());
  });

  it("has no ceiling when the setting is not set, or is empty", async () => {
    for (const extra of [on, { ...on, MARKETING_CEILING_PER_MONTH: "" }]) {
      const s = await setup(2);
      await earlier(s, await firstEmail(s), 50);
      const id = await armedAndDue(s);
      await timer(makeEnv(makeQueues(), extra));
      expect(await emailsOf(id)).toHaveLength(2);
    }
  });

  it("starts nothing and keeps the arming when everyone is over the ceiling", async () => {
    const s = await setup(1);
    await earlier(s, await firstEmail(s), 1);
    const id = await armedAndDue(s);
    const queues = makeQueues();
    await timer(makeEnv(queues, { ...on, MARKETING_CEILING_PER_MONTH: "1" }));
    expect(await emailsOf(id)).toEqual([]);
    const row = await rowOf(id);
    expect(row.status).toBe("draft");
    expect(row.scheduleApprovalId).not.toBeNull();
    expect(queues.marketing.flat().filter((job) => job.accountId === s.accountId)).toEqual([]);
  });

  it("fails the run for a bad value, names the setting without the value, and starts nothing", async () => {
    for (const bad of ["0", "many", "-3", "1.5"]) {
      const s = await setup(2);
      const id = await armedAndDue(s);
      const failure = await timer(
        makeEnv(makeQueues(), { ...on, MARKETING_CEILING_PER_MONTH: bad }),
      ).then(
        () => "",
        (error: unknown) => String(error),
      );
      expect(failure).toContain("MARKETING_CEILING_PER_MONTH");
      expect(failure).not.toContain(`"${bad}"`);
      expect(await emailsOf(id)).toEqual([]);
      expect(await rowOf(id)).toMatchObject({ status: "draft" });
    }
  });

  it("does not read the setting when the scheduled send job is off", async () => {
    const s = await setup(1);
    const id = await armedAndDue(s);
    const failure = await timer(
      makeEnv(makeQueues(), {
        SCHEDULED_SEND_MAX_LATE_HOURS: undefined,
        MARKETING_CEILING_PER_MONTH: "nope",
      }),
    ).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).not.toContain("MARKETING_CEILING_PER_MONTH");
    expect(await emailsOf(id)).toEqual([]);
  });

  it("never touches the transactional line", async () => {
    const s = await setup(2);
    await earlier(s, await firstEmail(s), 5);
    await armedAndDue(s);
    const queues = makeQueues();
    await timer(makeEnv(queues, { ...on, MARKETING_CEILING_PER_MONTH: "1" }));
    const others = queues.transactional.flat() as { body: Job }[];
    expect(others.filter((item) => item.body.accountId === s.accountId)).toEqual([]);
  });
});
