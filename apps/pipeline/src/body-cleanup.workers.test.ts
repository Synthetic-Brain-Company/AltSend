import { env } from "cloudflare:workers";
import { createR2BodyStore } from "@altsend/core";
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

// The body cleanup, started by the timer, in the real Cloudflare runtime with a real Postgres and
// a real R2 test bucket (D-109). Needs a migrated Postgres: set DATABASE_URL.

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
const DAY = 24 * 60 * 60 * 1000;
const cleanup = { BODY_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "100000" };

const queue = { send: async () => {}, sendBatch: async () => {} };

function makeEnv(
  extra: Record<string, string | undefined> = cleanup,
  bodies: unknown = env.BODIES,
) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: bodies,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    MARKETING_QUEUE: queue,
    TRANSACTIONAL_QUEUE: queue,
    ...settings,
    ...extra,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}
const timer = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the body cleanup job", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const store = createR2BodyStore(env.BODIES);
  const suffix = Math.random().toString(36).slice(2, 10);
  let accountId = "";
  let domainId = "";
  let contactId = "";

  const make = async (status: "sent" | "queued", ageDays: number) => {
    const [row] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId,
        stream: "transactional",
        fromAddress: `news@bcw-${suffix}.example.com`,
        subject: "Example",
        status,
        createdAt: new Date(Date.now() - ageDays * DAY),
      })
      .returning({ id: messages.id });
    if (!row) throw new Error("Setup failed.");
    await store.put({ accountId, messageId: row.id }, { text: "Private words." });
    return row.id;
  };
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    if (!row) throw new Error("The message is gone.");
    return row;
  };
  const hasBody = async (id: string) => (await store.get({ accountId, messageId: id })) !== null;

  beforeAll(async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Body Cleanup Door ${suffix}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountId = account.id;
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `bcw-${suffix}.example.com`, status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `bcw-${suffix}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    domainId = domain.id;
    contactId = contact.id;
  });

  afterAll(async () => {
    const rows = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.accountId, accountId));
    for (const row of rows) await env.BODIES.delete(`${accountId}/${row.id}`);
    await db.delete(messages).where(eq(messages.accountId, accountId));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
    await db.delete(contacts).where(eq(contacts.accountId, accountId));
    await db.delete(domains).where(eq(domains.accountId, accountId));
    await db.delete(accounts).where(eq(accounts.id, accountId));
    await close();
  });

  it("deletes the real body of an old email that ended, marks it, and logs it", async () => {
    const id = await make("sent", 40);
    expect(await hasBody(id)).toBe(true);
    await timer(makeEnv());
    expect(await hasBody(id)).toBe(false);
    expect((await rowOf(id)).bodyDeletedAt).toBeInstanceOf(Date);
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    expect(log.filter((entry) => entry.targetId === id).map((entry) => entry.action)).toEqual([
      "message.body_deleted",
    ]);
  });

  it("keeps the body of a young email and of a queued email", async () => {
    const young = await make("sent", 5);
    const queued = await make("queued", 400);
    await timer(makeEnv());
    expect(await hasBody(young)).toBe(true);
    expect(await hasBody(queued)).toBe(true);
    expect((await rowOf(young)).bodyDeletedAt).toBeNull();
    expect((await rowOf(queued)).bodyDeletedAt).toBeNull();
  });

  it("deletes nothing when BODY_RETENTION_DAYS is not set, and does not need the batch size", async () => {
    const id = await make("sent", 41);
    await timer(makeEnv({ BODY_RETENTION_DAYS: undefined, BODY_CLEANUP_BATCH_SIZE: undefined }));
    expect(await hasBody(id)).toBe(true);
    expect((await rowOf(id)).bodyDeletedAt).toBeNull();
  });

  it("fails the run, and names the setting, when the days are bad, and still sweeps", async () => {
    const id = await make("sent", 42);
    const failure = await timer(makeEnv({ ...cleanup, BODY_RETENTION_DAYS: "ten" })).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("BODY_RETENTION_DAYS");
    expect(failure).not.toContain("scheduled jobs failed");
    expect(await hasBody(id)).toBe(true);
  });

  it("fails the run when a body cannot be deleted, keeps the mark empty, and tries again next run", async () => {
    const id = await make("sent", 43);
    const broken = {
      put: env.BODIES.put.bind(env.BODIES),
      get: env.BODIES.get.bind(env.BODIES),
      delete: async () => {
        throw new Error("R2 is down.");
      },
    };
    const failure = await timer(makeEnv(cleanup, broken)).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("Some bodies could not be deleted.");
    expect(failure).not.toContain("R2 is down.");
    expect(await hasBody(id)).toBe(true);
    expect((await rowOf(id)).bodyDeletedAt).toBeNull();
    await timer(makeEnv());
    expect(await hasBody(id)).toBe(false);
    expect((await rowOf(id)).bodyDeletedAt).toBeInstanceOf(Date);
  });

  it("says how many jobs failed when all three fail", async () => {
    const failure = await timer(
      makeEnv({
        BODY_RETENTION_DAYS: "ten",
        AUTO_PAUSE_LOOKBACK_MS: undefined,
        SWEEP_BATCH_SIZE: undefined,
      }),
    ).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("All scheduled jobs failed.");
    expect(failure).toContain("AUTO_PAUSE_LOOKBACK_MS");
    expect(failure).toContain("SWEEP_BATCH_SIZE");
    expect(failure).toContain("BODY_RETENTION_DAYS");
  });
});
