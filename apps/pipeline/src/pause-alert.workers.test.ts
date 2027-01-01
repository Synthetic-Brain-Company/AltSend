import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { pauseStream } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  createDb,
  eq,
  inArray,
  members,
  streamPauses,
  user,
} from "@altsend/db";
import { readFromTestOutbox } from "@altsend/email";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import worker from "./index.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";

// The pause alert job, started by the timer, in the real Cloudflare runtime with a real Postgres
// and the send limiter object (D-148). SES is not called: the test outbox keeps the email, or a
// fake `fetch` stands in for SES. Needs a migrated Postgres: set DATABASE_URL.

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
const on = {
  PAUSE_ALERT_FROM: "alerts@example.com",
  PAUSE_ALERT_BATCH_SIZE: "1000",
  PAUSE_ALERT_FROM_NAME: "Example Alerts",
  PAUSE_ALERT_DASHBOARD_URL: "https://app.example.com/streams",
};

function makeEnv(extra: Record<string, string | undefined> = {}) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    MARKETING_QUEUE: { send: async () => {}, sendBatch: async () => {} },
    TRANSACTIONAL_QUEUE: { send: async () => {}, sendBatch: async () => {} },
    ...settings,
    ...extra,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}
const timer = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the pause alert job", () => {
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
  const userIds: string[] = [];
  let counter = 0;

  async function setup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Pause Alert ${suffix} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const email = `owner-${suffix}-${counter}@example.org`;
    const [person] = await db.insert(user).values({ name: "Example owner", email }).returning();
    if (!person) throw new Error("Setup failed.");
    userIds.push(person.id);
    await db.insert(members).values({ accountId: account.id, userId: person.id, role: "owner" });
    const { pauseId } = await pauseStream(db, {
      accountId: account.id,
      actor: { type: "system" },
      stream: "transactional",
      reason: "bounce_rate",
    });
    return { accountId: account.id, email, pauseId };
  }

  const rowOf = async (pauseId: string) => {
    const [row] = await db.select().from(streamPauses).where(eq(streamPauses.id, pauseId));
    if (!row) throw new Error("The pause is gone.");
    return row;
  };

  // The limiter has a burst of 3 in the tests. A clean state gives the job all 3.
  beforeEach(async () => {
    await runInDurableObject(env.SEND_LIMITER.getByName(SEND_LIMITER_NAME), async (_o, state) => {
      await state.storage.deleteAll();
    });
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(members).where(eq(members.accountId, id));
    }
    if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds));
    for (const id of accountIds) await db.delete(accounts).where(eq(accounts.id, id));
    await close();
  });

  it("tells the owner through the test outbox, and marks the pause as told", async () => {
    const { accountId, email, pauseId } = await setup();

    await timer(makeEnv({ ...on, ENV: "test" }));

    const mime = await readFromTestOutbox(env.BODIES, `${pauseId}_0`);
    expect(mime).not.toBeNull();
    expect(mime).toContain(`To: ${email}`);
    expect(mime).toContain("From: Example Alerts <alerts@example.com>");
    expect(mime).toContain("Subject: Your transactional emails are paused");
    expect((await rowOf(pauseId)).alertedAt).not.toBeNull();
    const told = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    expect(told.map((row) => row.action)).toContain("stream.pause_alerted.transactional");
  });

  it("does nothing, and opens nothing, while PAUSE_ALERT_FROM is not set", async () => {
    const { pauseId } = await setup();

    await timer(makeEnv({ ENV: "test" }));

    expect(await readFromTestOutbox(env.BODIES, `${pauseId}_0`)).toBeNull();
    expect((await rowOf(pauseId)).alertedAt).toBeNull();
  });

  it("sends through SES when ENV is not test", async () => {
    const { pauseId } = await setup();
    const calls: { payload: unknown }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      calls.push({ payload: JSON.parse(await request.text()) });
      return new Response(JSON.stringify({ MessageId: "ses-example-message" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      await timer(makeEnv(on));
    } finally {
      globalThis.fetch = realFetch;
    }

    const mine = calls.filter(
      (call) =>
        JSON.stringify((call.payload as { EmailTags?: unknown }).EmailTags) ===
        JSON.stringify([{ Name: "message_id", Value: `${pauseId}_0` }]),
    );
    expect(mine).toHaveLength(1);
    expect(await readFromTestOutbox(env.BODIES, `${pauseId}_0`)).toBeNull();
    expect((await rowOf(pauseId)).alertedAt).not.toBeNull();
  });

  it("fails the run in plain sight when SES refuses the email, and gives the pause back", async () => {
    const { pauseId } = await setup();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Example refusal." }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    try {
      await expect(timer(makeEnv(on))).rejects.toThrow(
        "Some pause alert emails could not be sent. Check the SES settings and PAUSE_ALERT_FROM.",
      );
    } finally {
      globalThis.fetch = realFetch;
    }

    // Nobody was told, so the next run tries again.
    expect((await rowOf(pauseId)).alertedAt).toBeNull();
    await timer(makeEnv({ ...on, ENV: "test" }));
    expect(await readFromTestOutbox(env.BODIES, `${pauseId}_0`)).not.toBeNull();
  });

  it("stops before it claims anything when a SES setting is missing", async () => {
    const { pauseId } = await setup();

    await expect(timer(makeEnv({ ...on, SES_REGION: undefined }))).rejects.toThrow(
      "The setting SES_REGION is not set.",
    );

    expect((await rowOf(pauseId)).alertedAt).toBeNull();
  });

  it("stops on a bad address, names the setting and claims nothing", async () => {
    const { pauseId } = await setup();

    const error = await timer(
      makeEnv({ ...on, ENV: "test", PAUSE_ALERT_FROM: "not an address" }),
    ).then(
      () => null,
      (e: unknown) => e,
    );

    expect(String(error)).toContain("PAUSE_ALERT_FROM");
    expect(String(error)).not.toContain("not an address");
    expect((await rowOf(pauseId)).alertedAt).toBeNull();
  });

  it("still runs when another job of the timer fails, and the run still fails in plain sight", async () => {
    const { pauseId } = await setup();

    // The auto-pause job needs this setting. Without it, it throws.
    const error = await timer(
      makeEnv({ ...on, ENV: "test", AUTO_PAUSE_LOOKBACK_MS: undefined }),
    ).then(
      () => null,
      (e: unknown) => e,
    );

    expect(String(error)).toContain("AUTO_PAUSE_LOOKBACK_MS");
    expect(await readFromTestOutbox(env.BODIES, `${pauseId}_0`)).not.toBeNull();
    expect((await rowOf(pauseId)).alertedAt).not.toBeNull();
  });

  it("does not tell the same pause twice on a second run", async () => {
    const { pauseId } = await setup();
    await timer(makeEnv({ ...on, ENV: "test" }));
    const first = (await rowOf(pauseId)).alertedAt;

    await timer(makeEnv({ ...on, ENV: "test" }));

    expect((await rowOf(pauseId)).alertedAt).toEqual(first);
  });
});
