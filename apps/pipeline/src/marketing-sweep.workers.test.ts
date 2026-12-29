import { env } from "cloudflare:workers";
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
import worker from "./index.js";
import type { Job } from "./queue-handler.js";

// The sweep for both streams, in the real Cloudflare runtime with a real Postgres (D-106). The
// queues are fakes that record what they were given. Needs a migrated Postgres: set DATABASE_URL.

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
const MINUTE = 60_000;

type Batches = Job[][];
const queue = (batches: Batches, failure?: string) => ({
  send: async () => {},
  sendBatch: async (list: { body: Job }[]) => {
    if (failure !== undefined) throw new Error(failure);
    batches.push(list.map((entry) => entry.body));
  },
});

function makeEnv(
  marketing: Batches,
  transactional: Batches,
  failures: { marketing?: string; transactional?: string } = {},
) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    MARKETING_QUEUE: queue(marketing, failures.marketing),
    TRANSACTIONAL_QUEUE: queue(transactional, failures.transactional),
    ...settings,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}
const sweep = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the sweep for both streams", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const suffix = Math.random().toString(36).slice(2, 10);
  let account = "";
  let domainId = "";
  let contactId = "";

  const make = async (
    stream: "transactional" | "marketing",
    changes: Partial<typeof messages.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(messages)
      .values({
        accountId: account,
        domainId,
        contactId,
        stream,
        fromAddress: `news@sw-${suffix}.example.com`,
        subject: "Example",
        createdAt: new Date(Date.now() - 60 * MINUTE),
        ...changes,
      })
      .returning({ id: messages.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  };
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    if (!row) throw new Error("The message is gone.");
    return row;
  };
  const clear = () => db.delete(messages).where(eq(messages.accountId, account));
  const idsOf = (batches: Batches) =>
    batches
      .flat()
      .filter((job) => job.accountId === account)
      .map((job) => job.messageId);

  beforeAll(async () => {
    const [row] = await db
      .insert(accounts)
      .values({ name: `Example Marketing Sweep ${suffix}` })
      .returning();
    if (!row) throw new Error("Setup failed.");
    account = row.id;
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account, name: `sw-${suffix}.example.com`, status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account, email: `sw-${suffix}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    domainId = domain.id;
    contactId = contact.id;
  });

  afterAll(async () => {
    await clear();
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, account));
    await db.delete(contacts).where(eq(contacts.accountId, account));
    await db.delete(domains).where(eq(domains.accountId, account));
    await db.delete(accounts).where(eq(accounts.id, account));
    await close();
  });

  it("puts each stream's lost email on that stream's own queue, and stamps it", async () => {
    const lostMarketing = await make("marketing");
    const lostTransactional = await make("transactional");
    const marketing: Batches = [];
    const transactional: Batches = [];

    await sweep(makeEnv(marketing, transactional));

    expect(idsOf(marketing)).toEqual([lostMarketing]);
    expect(idsOf(transactional)).toEqual([lostTransactional]);
    expect((await rowOf(lostMarketing)).lastQueuedAt).not.toBeNull();
    expect((await rowOf(lostTransactional)).lastQueuedAt).not.toBeNull();
    await clear();
  });

  it("fails a stuck marketing claim, and queues no job for it", async () => {
    const stuck = await make("marketing", {
      sendingStartedAt: new Date(Date.now() - 60 * MINUTE),
    });
    const marketing: Batches = [];
    await sweep(makeEnv(marketing, []));
    expect(await rowOf(stuck)).toMatchObject({ status: "failed", failureCode: "outcome_unknown" });
    expect(idsOf(marketing)).not.toContain(stuck);
    await clear();
  });

  it("still sweeps transactional mail when the marketing queue is down, and says so", async () => {
    const lostMarketing = await make("marketing");
    const lostTransactional = await make("transactional");
    const transactional: Batches = [];
    await expect(
      sweep(makeEnv([], transactional, { marketing: "The marketing queue is down." })),
    ).rejects.toThrow("The marketing queue is down.");
    expect(idsOf(transactional)).toEqual([lostTransactional]);
    expect((await rowOf(lostMarketing)).lastQueuedAt).toBeNull();
    await clear();
  });

  it("still sweeps marketing mail when the transactional queue is down, and says so", async () => {
    const lostMarketing = await make("marketing");
    const lostTransactional = await make("transactional");
    const marketing: Batches = [];
    await expect(
      sweep(makeEnv(marketing, [], { transactional: "The transactional queue is down." })),
    ).rejects.toThrow("The transactional queue is down.");
    expect(idsOf(marketing)).toEqual([lostMarketing]);
    expect((await rowOf(lostTransactional)).lastQueuedAt).toBeNull();
    await clear();
  });

  it("says plainly that both failed when both queues are down", async () => {
    await make("marketing");
    await make("transactional");
    await expect(
      sweep(makeEnv([], [], { marketing: "Down one.", transactional: "Down two." })),
    ).rejects.toThrow("The sweep failed for both streams.");
    await clear();
  });
});
