import { env } from "cloudflare:workers";
import {
  accounts,
  createDb,
  eq,
  inArray,
  memberInvites,
  rateLimit,
  session,
  user,
  verification,
} from "@altsend/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";

// The sign-in clean-up, started by the timer, in the real Cloudflare runtime with a real Postgres
// (D-154). Needs a migrated Postgres: set DATABASE_URL.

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
const cleanup = { SIGN_IN_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "100000" };

const queue = { send: async () => {}, sendBatch: async () => {} };

function makeEnv(extra: Record<string, string | undefined> = cleanup) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: unknown }).HYPERDRIVE,
    MARKETING_QUEUE: queue,
    TRANSACTIONAL_QUEUE: queue,
    ...settings,
    ...extra,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}
const timer = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the sign-in clean-up job", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const suffix = Math.random().toString(36).slice(2, 10);
  let userId = "";
  let accountId = "";
  let counter = 0;
  const sessionIds: string[] = [];
  const limitKeys: string[] = [];
  const linkIds: string[] = [];
  const inviteIds: string[] = [];

  const makeSession = async (ageDays: number) => {
    const [row] = await db
      .insert(session)
      .values({
        token: `secret-token-${suffix}-${++counter}`,
        expiresAt: new Date(Date.now() - ageDays * DAY),
        updatedAt: new Date(),
        userId,
        ipAddress: "203.0.113.77",
      })
      .returning({ id: session.id });
    if (!row) throw new Error("Setup failed.");
    sessionIds.push(row.id);
    return row.id;
  };
  const makeCount = async (ageDays: number) => {
    const key = `203.0.113.78-${suffix}-${++counter}/sign-in/email`;
    limitKeys.push(key);
    await db.insert(rateLimit).values({ key, count: 2, lastRequest: Date.now() - ageDays * DAY });
    return key;
  };
  const makeLink = async (ageDays: number) => {
    const [row] = await db
      .insert(verification)
      .values({
        identifier: `id-${suffix}-${++counter}`,
        value: "value",
        expiresAt: new Date(Date.now() - ageDays * DAY),
      })
      .returning({ id: verification.id });
    if (!row) throw new Error("Setup failed.");
    linkIds.push(row.id);
    return row.id;
  };
  const makeInvite = async (endedDaysAgo: number) => {
    const [row] = await db
      .insert(memberInvites)
      .values({
        accountId,
        email: `private-${suffix}-${++counter}@example.org`,
        role: "developer",
        tokenHash: `hash-${suffix}-${counter}`,
        expiresAt: new Date(Date.now() - endedDaysAgo * DAY),
      })
      .returning({ id: memberInvites.id });
    if (!row) throw new Error("Setup failed.");
    inviteIds.push(row.id);
    return row.id;
  };
  const there = {
    session: async (id: string) =>
      (await db.select().from(session).where(eq(session.id, id))).length === 1,
    count: async (key: string) =>
      (await db.select().from(rateLimit).where(eq(rateLimit.key, key))).length === 1,
    link: async (id: string) =>
      (await db.select().from(verification).where(eq(verification.id, id))).length === 1,
    invite: async (id: string) =>
      (await db.select().from(memberInvites).where(eq(memberInvites.id, id))).length === 1,
  };

  beforeAll(async () => {
    const [person] = await db
      .insert(user)
      .values({ name: "Example Clean", email: `clean-${suffix}@example.org` })
      .returning();
    const [made] = await db
      .insert(accounts)
      .values({ name: `Example Clean Door ${suffix}` })
      .returning();
    if (!person || !made) throw new Error("Setup failed.");
    userId = person.id;
    accountId = made.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db.delete(memberInvites).where(inArray(memberInvites.id, inviteIds));
    await db.delete(session).where(inArray(session.id, sessionIds));
    await db.delete(rateLimit).where(inArray(rateLimit.key, limitKeys));
    await db.delete(verification).where(inArray(verification.id, linkIds));
    await db.delete(accounts).where(eq(accounts.id, accountId));
    await db.delete(user).where(eq(user.id, userId));
    await close();
  });

  it("deletes old rows of all four kinds and keeps young ones, and logs counts only", async () => {
    const oldSession = await makeSession(40);
    const youngSession = await makeSession(5);
    const oldCount = await makeCount(40);
    const youngCount = await makeCount(1);
    const oldLink = await makeLink(40);
    const youngLink = await makeLink(5);
    const oldInvite = await makeInvite(40);
    const youngInvite = await makeInvite(5);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await timer(makeEnv());
    for (const gone of [
      await there.session(oldSession),
      await there.count(oldCount),
      await there.link(oldLink),
      await there.invite(oldInvite),
    ]) {
      expect(gone).toBe(false);
    }
    for (const kept of [
      await there.session(youngSession),
      await there.count(youngCount),
      await there.link(youngLink),
      await there.invite(youngInvite),
    ]) {
      expect(kept).toBe(true);
    }
    const lines = log.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.includes("sign_in_cleanup"));
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      "event",
      "invites",
      "rateLimits",
      "sessions",
      "verifications",
    ]);
    expect(parsed.sessions).toBeGreaterThanOrEqual(1);
    expect(lines[0]).not.toMatch(/203\.0\.113|example\.org|secret-token/);
  });

  it("deletes nothing when SIGN_IN_RETENTION_DAYS is not set, and does not need the batch size", async () => {
    const old = await makeSession(41);
    const oldCount = await makeCount(41);
    await timer(makeEnv({ SIGN_IN_RETENTION_DAYS: undefined, BODY_CLEANUP_BATCH_SIZE: undefined }));
    expect(await there.session(old)).toBe(true);
    expect(await there.count(oldCount)).toBe(true);
  });

  it("fails the run, and names the setting, when the days are bad", async () => {
    const old = await makeSession(42);
    const failure = await timer(makeEnv({ ...cleanup, SIGN_IN_RETENTION_DAYS: "ten" })).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("SIGN_IN_RETENTION_DAYS");
    expect(failure).not.toContain("scheduled jobs failed");
    expect(await there.session(old)).toBe(true);
  });

  it("runs after the other jobs, even when one of them fails", async () => {
    const old = await makeSession(43);
    const failure = await timer(makeEnv({ ...cleanup, AUTO_PAUSE_LOOKBACK_MS: undefined })).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("AUTO_PAUSE_LOOKBACK_MS");
    expect(await there.session(old)).toBe(false);
  });

  it("keeps the retention time it is given: 90 days keeps a row that is 40 days old", async () => {
    const old = await makeSession(44);
    await timer(makeEnv({ ...cleanup, SIGN_IN_RETENTION_DAYS: "90" }));
    expect(await there.session(old)).toBe(true);
    await timer(makeEnv());
    expect(await there.session(old)).toBe(false);
  });
});
