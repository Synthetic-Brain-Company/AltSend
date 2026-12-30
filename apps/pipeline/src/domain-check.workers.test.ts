import { env } from "cloudflare:workers";
import { accounts, activityLogEntries, approvalRequests, createDb, domains, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";

// The domain check, started by the timer, in the real Cloudflare runtime with a real Postgres
// (D-122). SES is a fake: no test calls SES. Needs a migrated Postgres: set DATABASE_URL.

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
const on = { DOMAIN_CHECK_MAX_AGE_HOURS: "72", DOMAIN_CHECK_BATCH_SIZE: "2" };
const queue = { send: async () => {}, sendBatch: async () => {} };

function makeEnv(extra: Record<string, string | undefined> = on) {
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

describe("the domain check job", () => {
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
  const realFetch = globalThis.fetch;
  // The calls that reached our fake SES: the method and the path, never a key.
  const sesCalls: { method: string; path: string }[] = [];
  let answer: (name: string) => Response = () => new Response("{}", { status: 500 });

  // Old enough to go first, and young enough to be inside the age limit of 72 hours. A batch of
  // two is then these two, so no domain of another test is touched.
  const make = async () => {
    const [row] = await db
      .insert(domains)
      .values({
        accountId,
        name: `job${++counter}-${suffix}.example.com`,
        status: "pending",
        createdAt: new Date(Date.now() - 60 * HOUR),
        dkimTokens: ["old1", "old2", "old3"],
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  };
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(domains).where(eq(domains.id, id));
    if (!row) throw new Error("The domain is gone.");
    return row;
  };
  const identity = (status: string, verified: boolean) =>
    new Response(
      JSON.stringify({
        DkimAttributes: { Tokens: ["tok1", "tok2", "tok3"], Status: status },
        VerifiedForSendingStatus: verified,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  beforeAll(async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Domain Check ${suffix}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountId = account.id;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (!url.hostname.startsWith("email.")) return realFetch(request);
      sesCalls.push({ method: request.method, path: url.pathname });
      return answer(decodeURIComponent(url.pathname.split("/").pop() ?? ""));
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
    await db.delete(approvalRequests).where(eq(approvalRequests.accountId, accountId));
    await db.delete(domains).where(eq(domains.accountId, accountId));
    await db.delete(accounts).where(eq(accounts.id, accountId));
    await close();
  });

  it("verifies a pending domain when SES lets it send, and logs one entry by the system", async () => {
    const first = await make();
    const second = await make();
    answer = (name) =>
      name === first.name ? identity("SUCCESS", true) : identity("PENDING", false);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const before = sesCalls.length;
    try {
      await timer(makeEnv());
      const calls = sesCalls.slice(before);
      expect(calls).toHaveLength(2);
      // The job only reads. It never makes or removes a domain in SES.
      expect(calls.every((call) => call.method === "GET")).toBe(true);
      const line = log.mock.calls
        .map((call) => String(call[0]))
        .find((text) => text.includes("domain_check"));
      expect(line).toBeDefined();
      // Counts only: no domain name, no account.
      expect(line).not.toContain(first.name);
      expect(line).not.toContain(accountId);
      expect(JSON.parse(line ?? "{}")).toMatchObject({
        event: "domain_check",
        verified: 1,
        failed: 0,
        unavailable: false,
      });
    } finally {
      log.mockRestore();
    }
    expect(await rowOf(first.id)).toMatchObject({
      status: "verified",
      dkimTokens: ["tok1", "tok2", "tok3"],
    });
    expect((await rowOf(second.id)).status).toBe("pending");
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    expect(entries.map((entry) => [entry.action, entry.actorType, entry.targetId])).toEqual([
      ["domain.verified", "system", first.id],
    ]);
    await db.delete(domains).where(eq(domains.accountId, accountId));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  });

  it("fails a domain when SES says the DNS check failed", async () => {
    const one = await make();
    const two = await make();
    answer = () => identity("FAILED", false);
    await timer(makeEnv());
    expect((await rowOf(one.id)).status).toBe("failed");
    expect((await rowOf(two.id)).status).toBe("failed");
    await db.delete(domains).where(eq(domains.accountId, accountId));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  });

  it("fails a domain that SES does not know", async () => {
    const one = await make();
    const two = await make();
    answer = () =>
      new Response(JSON.stringify({ message: "x" }), {
        status: 404,
        headers: { "x-amzn-errortype": "NotFoundException" },
      });
    await timer(makeEnv());
    expect((await rowOf(one.id)).status).toBe("failed");
    expect((await rowOf(two.id)).status).toBe("failed");
    await db.delete(domains).where(eq(domains.accountId, accountId));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  });

  it("keeps the domains pending, and does not fail the run, when SES is down", async () => {
    const one = await make();
    const two = await make();
    answer = () => new Response("{}", { status: 503 });
    const before = sesCalls.length;
    await timer(makeEnv());
    // One call: the run stops at the first outage.
    expect(sesCalls.length - before).toBe(1);
    expect((await rowOf(one.id)).status).toBe("pending");
    expect((await rowOf(two.id)).status).toBe("pending");
    await db.delete(domains).where(eq(domains.accountId, accountId));
  });

  it("never calls SES when DOMAIN_CHECK_MAX_AGE_HOURS is not set", async () => {
    const one = await make();
    answer = () => identity("SUCCESS", true);
    const before = sesCalls.length;
    await timer(makeEnv({ DOMAIN_CHECK_MAX_AGE_HOURS: undefined, DOMAIN_CHECK_BATCH_SIZE: "2" }));
    await timer(makeEnv({ DOMAIN_CHECK_MAX_AGE_HOURS: "", DOMAIN_CHECK_BATCH_SIZE: "2" }));
    expect(sesCalls.length).toBe(before);
    expect((await rowOf(one.id)).status).toBe("pending");
    await db.delete(domains).where(eq(domains.accountId, accountId));
  });

  it("fails the run, and names the setting, when the hours are bad, and calls nothing", async () => {
    const one = await make();
    answer = () => identity("SUCCESS", true);
    const before = sesCalls.length;
    const failure = await timer(
      makeEnv({ DOMAIN_CHECK_MAX_AGE_HOURS: "a week", DOMAIN_CHECK_BATCH_SIZE: "2" }),
    ).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("DOMAIN_CHECK_MAX_AGE_HOURS");
    expect(failure).not.toContain("a week");
    expect(sesCalls.length).toBe(before);
    expect((await rowOf(one.id)).status).toBe("pending");
    await db.delete(domains).where(eq(domains.accountId, accountId));
  });

  it("fails the run when the SES settings are missing, and names the setting", async () => {
    const one = await make();
    const failure = await timer(makeEnv({ ...on, SES_REGION: undefined })).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("SES_REGION");
    expect((await rowOf(one.id)).status).toBe("pending");
    await db.delete(domains).where(eq(domains.accountId, accountId));
  });

  it("does not hold back the approval expiry when it fails", async () => {
    const [request] = await db
      .insert(approvalRequests)
      .values({
        accountId,
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${suffix}`,
        summary: "Remove the thing.",
        requestedByType: "system",
        createdAt: new Date(Date.now() - 30 * HOUR),
      })
      .returning({ id: approvalRequests.id });
    if (!request) throw new Error("Setup failed.");
    const failure = await timer(
      makeEnv({ ...on, DOMAIN_CHECK_MAX_AGE_HOURS: "bad", APPROVAL_TTL_HOURS: "24" }),
    ).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain("DOMAIN_CHECK_MAX_AGE_HOURS");
    const [after] = await db
      .select({ status: approvalRequests.status })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, request.id));
    expect(after?.status).toBe("expired");
    await db.delete(approvalRequests).where(eq(approvalRequests.accountId, accountId));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  });
});
