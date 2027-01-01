import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  senderIdentities,
  streamPauses,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";
import type { Job, JobMessage } from "./queue-handler.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";

// The daily cap for each account, and the reserved slots, through the real marketing queue
// (D-147): the Worker, a real Postgres through a Hyperdrive binding and the send limiter object.
// Only SES is faked, because a test must never call SES. Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const QUEUE = "example-marketing-queue";
const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  SES_BLOCK_ERROR_TYPES: "AccountSuspendedException,SendingPausedException",
  MARKETING_QUEUE_NAME: QUEUE,
  UNSUBSCRIBE_SECRET: "example-unsubscribe-secret-0123456789abcdef",
  UNSUBSCRIBE_BASE_URL: "https://links.example.com",
};

type Requeued = { job: Job; options: { delaySeconds?: number } | undefined };

function makeEnv(requeued: Requeued[]) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: { send: async () => {} },
    MARKETING_QUEUE: {
      send: async (job: Job, options?: { delaySeconds?: number }) => {
        requeued.push({ job, options });
      },
    },
    ...settings,
  } as unknown as Parameters<typeof worker.queue>[1];
}

function makeMessage(body: unknown) {
  const calls: string[] = [];
  const message: JobMessage = {
    body,
    ack: () => {
      calls.push("ack");
    },
    retry: () => {
      calls.push("retry");
    },
  };
  return { message, calls };
}

const run = (messages: JobMessage[], environment: ReturnType<typeof makeEnv>) =>
  worker.queue(
    { messages, queue: QUEUE } as unknown as Parameters<typeof worker.queue>[0],
    environment,
  );

describe("the marketing queue shares the send rate and the day", () => {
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
  const realFetch = globalThis.fetch;
  const sesCalls: unknown[] = [];
  let counter = 0;

  type Setup = { accountId: string; domainId: string; broadcastId: string; name: string };
  const setups: Setup[] = [];

  const limiter = () => env.SEND_LIMITER.getByName(SEND_LIMITER_NAME);
  // Gives the limiter object its settings for this test, and a clean state. The test settings of
  // the Worker are 3 slots, a very slow refill and a daily cap of 2 for marketing.
  const limiterWith = (extra: Record<string, string>) =>
    runInDurableObject(limiter(), async (instance, state) => {
      await state.storage.deleteAll();
      Reflect.set(instance, "env", { ...baseEnv, ...extra });
    });
  let baseEnv: Record<string, string> = {};

  async function makeAccount(label: string): Promise<Setup> {
    const name = `${label}-${suffix}`;
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Account Cap ${name}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: `${name}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${name}.example.com`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId: account.id,
        name: "Account cap news",
        senderId: sender.id,
        subject: "News from the account cap test",
        bodyText: "Hello from the account cap test.",
        status: "sending",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    const made = { accountId: account.id, domainId: domain.id, broadcastId: broadcast.id, name };
    setups.push(made);
    return made;
  }

  // One saved marketing email, the way a broadcast send leaves it.
  async function saved(of: Setup): Promise<Job> {
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId: of.accountId,
        email: `cap${++counter}-${suffix}@example.org`,
        subscriptionStatus: "subscribed",
      })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: of.accountId,
        domainId: of.domainId,
        contactId: contact.id,
        stream: "marketing",
        fromAddress: `news@${of.name}.example.com`,
        fromName: "Example News",
        subject: "News from the account cap test",
        broadcastId: of.broadcastId,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { accountId: of.accountId, messageId: message.id };
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    if (!row) throw new Error("The message is gone.");
    return row;
  };

  beforeAll(async () => {
    baseEnv = await runInDurableObject(limiter(), async (instance) => ({
      ...(instance as unknown as { env: Record<string, string> }).env,
    }));
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      sesCalls.push(JSON.parse(await request.text()));
      return new Response(JSON.stringify({ MessageId: "ses-example-message" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await limiterWith({});
    for (const id of accountIds) {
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

  it("holds the second email of an account at its cap, and sends the email of another account", async () => {
    await limiterWith({ MARKETING_DAILY_CAP: "none", MARKETING_ACCOUNT_DAILY_CAP: "1" });
    const a = await makeAccount("a");
    const b = await makeAccount("b");
    const [a1, a2, b1] = [await saved(a), await saved(a), await saved(b)] as [Job, Job, Job];
    const items = [a1, a2, b1].map((job) => makeMessage(job));
    const requeued: Requeued[] = [];
    const before = sesCalls.length;

    await run(
      items.map((item) => item.message),
      makeEnv(requeued),
    );

    // Two went to SES: the first of A, and the first of B.
    expect(sesCalls.length - before).toBe(2);
    for (const item of items) expect(item.calls).toEqual(["ack"]);
    expect((await rowOf(a1.messageId)).status).toBe("sent");
    expect((await rowOf(b1.messageId)).status).toBe("sent");
    // The second of A waits for the next day. It is put back on the queue, claims nothing, and the
    // sweep is told that it is on its way.
    expect(requeued).toHaveLength(1);
    expect(requeued[0]?.job).toEqual(a2);
    expect(requeued[0]?.options?.delaySeconds).toBeGreaterThan(1);
    expect(await rowOf(a2.messageId)).toMatchObject({ status: "queued", sendingStartedAt: null });
  });

  it("leaves the last slots of the burst for transactional mail", async () => {
    // 3 slots, 2 reserved: marketing may take 1.
    await limiterWith({ MARKETING_DAILY_CAP: "none", MARKETING_RESERVED_SLOTS: "2" });
    const a = await makeAccount("c");
    const [first, second] = [await saved(a), await saved(a)] as [Job, Job];
    const items = [first, second].map((job) => makeMessage(job));
    const requeued: Requeued[] = [];
    const before = sesCalls.length;

    await run(
      items.map((item) => item.message),
      makeEnv(requeued),
    );

    expect(sesCalls.length - before).toBe(1);
    expect((await rowOf(first.messageId)).status).toBe("sent");
    expect(requeued.map((item) => item.job)).toEqual([second]);
    // The two reserved slots are still there for a transactional send.
    const slots = await runInDurableObject(limiter(), async (instance) => [
      await instance.trySlot("transactional"),
      await instance.trySlot("transactional"),
    ]);
    expect(slots).toEqual([{ allowed: true }, { allowed: true }]);
  });
});
