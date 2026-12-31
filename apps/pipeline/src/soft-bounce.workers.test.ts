import { env } from "cloudflare:workers";
import { createR2BodyStore, type SesEventJob, sendTransactional } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";
import type { JobMessage } from "./queue-handler.js";

// The soft-bounce rule (D-135) in the SES news job, in the real Cloudflare runtime with a real
// Postgres through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const QUEUE = "altsend-ses-events";

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    SES_EVENTS_QUEUE_NAME: (env as unknown as { SES_EVENTS_QUEUE_NAME: string })
      .SES_EVENTS_QUEUE_NAME,
    ...overrides,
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
    { queue: QUEUE, messages } as unknown as Parameters<typeof worker.queue>[0],
    environment,
  );

const RULE_ON = { SOFT_BOUNCE_LIMIT: "3", SOFT_BOUNCE_WINDOW_DAYS: "7" };

describe("the SES news job with the soft-bounce rule", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const bodies = createR2BodyStore(env.BODIES);
  let account = "";
  let counter = 0;

  beforeAll(async () => {
    const [row] = await db.insert(accounts).values({ name: "Example Soft Bounce" }).returning();
    if (!row) throw new Error("Setup failed.");
    account = row.id;
    await db
      .insert(domains)
      .values({ accountId: account, name: "verified.example.com", status: "verified" });
  });

  afterAll(async () => {
    await db.delete(emailEvents).where(eq(emailEvents.accountId, account));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, account));
    await db.delete(messages).where(eq(messages.accountId, account));
    await db.delete(suppressions).where(eq(suppressions.accountId, account));
    await db.delete(contacts).where(eq(contacts.accountId, account));
    await db.delete(domains).where(eq(domains.accountId, account));
    await db.delete(accounts).where(eq(accounts.id, account));
    await close();
  });

  async function save(address: string) {
    const result = await sendTransactional(
      db,
      {
        accountId: account,
        actor: { type: "system" },
        from: "hello@verified.example.com",
        to: address,
        subject: "Example subject",
        text: "Example body.",
      },
      { bodies },
    );
    if (!result.ok) throw new Error("Setup failed.");
    return result.messageId;
  }
  const job = (messageId: string, type: SesEventJob["type"], day: number): SesEventJob => ({
    messageId,
    type,
    sourceEventId: `ses:${type}:${messageId}`,
    occurredAt: `2026-12-${String(10 + day).padStart(2, "0")}T12:00:00Z`,
  });
  const suppressionsOf = (address: string) =>
    db
      .select()
      .from(suppressions)
      .where(and(eq(suppressions.accountId, account), eq(suppressions.email, address)));
  // One soft bounce for each of `count` new emails to the address, a day apart, in one batch.
  async function softBounces(
    address: string,
    count: number,
    environment: ReturnType<typeof makeEnv>,
  ) {
    const one = [];
    for (let day = 0; day < count; day++) {
      one.push(makeMessage(job(await save(address), "soft_bounce", day)));
    }
    await run(
      one.map((item) => item.message),
      environment,
    );
    return one.map((item) => item.calls);
  }

  it("blocks marketing mail to the address after the limit, with the settings on", async () => {
    const address = `soft-on${++counter}@example.org`;
    const calls = await softBounces(address, 3, makeEnv(RULE_ON));
    expect(calls).toEqual([["ack"], ["ack"], ["ack"]]);
    const rows = await suppressionsOf(address);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "soft_bounce", scope: "marketing" });
  });

  it("does not block before the limit", async () => {
    const address = `soft-two${++counter}@example.org`;
    await softBounces(address, 2, makeEnv(RULE_ON));
    expect(await suppressionsOf(address)).toEqual([]);
  });

  it("does nothing when the settings are not set", async () => {
    const address = `soft-off${++counter}@example.org`;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await softBounces(address, 4, makeEnv());
    expect(await suppressionsOf(address)).toEqual([]);
    // Not set is a normal state, so the log does not call it a bad setting.
    for (const call of log.mock.calls)
      expect(String(call[0])).not.toContain("softBounceSettingInvalid");
    log.mockRestore();
  });

  it.each([
    ["only the limit is set", { SOFT_BOUNCE_LIMIT: "3" }],
    ["only the days are set", { SOFT_BOUNCE_WINDOW_DAYS: "7" }],
    ["the limit is not a number", { SOFT_BOUNCE_LIMIT: "many", SOFT_BOUNCE_WINDOW_DAYS: "7" }],
    ["the limit is 1", { SOFT_BOUNCE_LIMIT: "1", SOFT_BOUNCE_WINDOW_DAYS: "7" }],
    ["the days are 0", { SOFT_BOUNCE_LIMIT: "3", SOFT_BOUNCE_WINDOW_DAYS: "0" }],
  ])(
    "keeps saving news when %s, turns the rule off, and says so in the log",
    async (_name, settings) => {
      const address = `soft-bad${++counter}@example.org`;
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const calls = await softBounces(address, 3, makeEnv(settings));
      expect(calls).toEqual([["ack"], ["ack"], ["ack"]]);
      expect(await suppressionsOf(address)).toEqual([]);
      const line = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
      expect(line).toMatchObject({
        event: "ses_events_batch",
        recorded: 3,
        softBounceSettingInvalid: true,
      });
      log.mockRestore();
    },
  );

  it("still blocks all mail after a hard bounce when a setting is bad", async () => {
    const address = `soft-hard${++counter}@example.org`;
    const id = await save(address);
    const one = makeMessage(job(id, "hard_bounce", 0));
    await run([one.message], makeEnv({ SOFT_BOUNCE_LIMIT: "oops", SOFT_BOUNCE_WINDOW_DAYS: "7" }));
    expect(one.calls).toEqual(["ack"]);
    expect((await suppressionsOf(address))[0]).toMatchObject({ reason: "bounce", scope: "all" });
  });

  it("never writes an address or a message ID in the log line", async () => {
    const address = `soft-log${++counter}@example.org`;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await softBounces(address, 3, makeEnv(RULE_ON));
    const text = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).not.toContain(address);
    expect(text).not.toMatch(/msg_/);
    log.mockRestore();
  });
});
