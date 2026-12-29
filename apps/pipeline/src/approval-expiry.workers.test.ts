import { env } from "cloudflare:workers";
import { accounts, activityLogEntries, approvalRequests, createDb, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The approval expiry, started by the timer, in the real Cloudflare runtime with a real Postgres
// (D-114). Needs a migrated Postgres: set DATABASE_URL.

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
const ttl = { APPROVAL_TTL_HOURS: "24" };

const queue = { send: async () => {}, sendBatch: async () => {} };

function makeEnv(extra: Record<string, string | undefined> = ttl) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    MARKETING_QUEUE: queue,
    TRANSACTIONAL_QUEUE: queue,
    ...settings,
    ...extra,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}
const timer = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the approval expiry job", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const suffix = Math.random().toString(36).slice(2, 10);
  let accountId = "";
  let counter = 0;

  const make = async (ageHours: number) => {
    const [row] = await db
      .insert(approvalRequests)
      .values({
        accountId,
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${suffix}_${++counter}`,
        summary: "Remove the thing.",
        requestedByType: "system",
        createdAt: new Date(Date.now() - ageHours * HOUR),
      })
      .returning({ id: approvalRequests.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  };
  const statusOf = async (id: string) => {
    const [row] = await db.select().from(approvalRequests).where(eq(approvalRequests.id, id));
    if (!row) throw new Error("The request is gone.");
    return row.status;
  };

  beforeAll(async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Approval Expiry ${suffix}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountId = account.id;
  });

  afterAll(async () => {
    await db.delete(approvalRequests).where(eq(approvalRequests.accountId, accountId));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
    await db.delete(accounts).where(eq(accounts.id, accountId));
    await close();
  });

  it("ends an old waiting request, keeps a new one, and logs one entry by the system", async () => {
    const old = await make(30);
    const fresh = await make(2);
    await timer(makeEnv());
    expect(await statusOf(old)).toBe("expired");
    expect(await statusOf(fresh)).toBe("pending");
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    expect(log.map((entry) => [entry.action, entry.actorType, entry.targetId])).toEqual([
      ["approval.expired.delete_data", "system", old],
    ]);
  });

  it("ends nothing when APPROVAL_TTL_HOURS is not set", async () => {
    const id = await make(500);
    await timer(makeEnv({ APPROVAL_TTL_HOURS: undefined }));
    expect(await statusOf(id)).toBe("pending");
    await timer(makeEnv({ APPROVAL_TTL_HOURS: "" }));
    expect(await statusOf(id)).toBe("pending");
  });

  it("fails the run, and names the setting, when the hours are bad, and ends nothing", async () => {
    const id = await make(501);
    const failure = await timer(makeEnv({ APPROVAL_TTL_HOURS: "a day" })).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("APPROVAL_TTL_HOURS");
    expect(failure).not.toContain("a day");
    expect(await statusOf(id)).toBe("pending");
  });

  it("ends the request on the next run when the first run failed in another job", async () => {
    const id = await make(502);
    const failure = await timer(makeEnv({ ...ttl, AUTO_PAUSE_LOOKBACK_MS: undefined })).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("AUTO_PAUSE_LOOKBACK_MS");
    // The other jobs failing does not hold back the expiry.
    expect(await statusOf(id)).toBe("expired");
  });
});
