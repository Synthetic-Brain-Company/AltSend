import { env } from "cloudflare:workers";
import { createR2BodyStore, type SesEventJob, sendTransactional } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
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

// News that comes back from the SES dead-letter queue (D-057), in the real Cloudflare runtime with
// a real Postgres through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const raw = env as unknown as {
  HYPERDRIVE?: { connectionString: string };
  SES_EVENTS_QUEUE_NAME: string;
  SES_EVENTS_DEAD_LETTER_QUEUE_NAME: string;
};
const NEWS = raw.SES_EVENTS_QUEUE_NAME;
const DEAD = raw.SES_EVENTS_DEAD_LETTER_QUEUE_NAME;

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    HYPERDRIVE: raw.HYPERDRIVE,
    SES_EVENTS_QUEUE_NAME: NEWS,
    SES_EVENTS_DEAD_LETTER_QUEUE_NAME: DEAD,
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

const run = (
  messages: JobMessage[],
  queue: string | undefined,
  environment: ReturnType<typeof makeEnv> = makeEnv(),
) =>
  worker.queue({ queue, messages } as unknown as Parameters<typeof worker.queue>[0], environment);

describe("the SES news dead-letter queue", () => {
  it("is named by a setting, and the name is not the news queue", () => {
    expect(DEAD).toBe("altsend-ses-events-dlq");
    expect(DEAD).not.toBe(NEWS);
  });

  it("throws on a missing database binding, and acknowledges nothing, so the news is tried again", async () => {
    const one = makeMessage({});
    await expect(run([one.message], DEAD, makeEnv({ HYPERDRIVE: undefined }))).rejects.toThrow(
      "The HYPERDRIVE binding is not set.",
    );
    expect(one.calls).toEqual([]);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
  ])("does not treat a batch as dead-letter news when the setting is %s", async (_name, value) => {
    // The batch then goes down the transactional path, which stops on its first missing SES
    // setting. It must not be saved as news.
    const one = makeMessage({});
    await expect(
      run([one.message], DEAD, makeEnv({ SES_EVENTS_DEAD_LETTER_QUEUE_NAME: value })),
    ).rejects.toThrow(/SES_REGION|setting/);
    expect(one.calls).toEqual([]);
  });

  it("does not treat a batch with no queue name as dead-letter news, even when the setting is empty", async () => {
    const one = makeMessage({});
    await expect(
      run([one.message], undefined, makeEnv({ SES_EVENTS_DEAD_LETTER_QUEUE_NAME: "" })),
    ).rejects.toThrow(/SES_REGION|setting/);
  });

  describe("with a real database", () => {
    const connectionString = raw.HYPERDRIVE?.connectionString;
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
      const [row] = await db.insert(accounts).values({ name: "Example Dead Letter" }).returning();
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

    async function makeSavedMessage() {
      const result = await sendTransactional(
        db,
        {
          accountId: account,
          actor: { type: "system" },
          from: "hello@verified.example.com",
          to: `recipient${++counter}@example.org`,
          subject: "Example subject",
          text: "Example body.",
        },
        { bodies },
      );
      if (!result.ok) throw new Error("Setup failed.");
      return result.messageId;
    }
    const jobFor = (messageId: string, type: SesEventJob["type"]): SesEventJob => ({
      messageId,
      type,
      sourceEventId: `ses:${type}:${messageId}`,
      occurredAt: "2026-12-23T12:00:00Z",
    });
    const statusOf = async (id: string) =>
      (await db.select().from(messages).where(eq(messages.id, id)))[0]?.status;

    it("saves news that comes back, with no SES setting, and says so in the log", async () => {
      const messageId = await makeSavedMessage();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const one = makeMessage(jobFor(messageId, "hard_bounce"));

      await run([one.message], DEAD);

      expect(one.calls).toEqual(["ack"]);
      expect(await statusOf(messageId)).toBe("bounced");
      const line = String(log.mock.calls.at(-1)?.[0]);
      expect(JSON.parse(line)).toEqual({
        event: "ses_events_batch",
        recorded: 1,
        duplicate: 0,
        unknownMessage: 0,
        invalid: 0,
        errors: 0,
        deadLetter: true,
      });
      expect(line).not.toContain(messageId);
      log.mockRestore();
    });

    it("suppresses the address after a bounce that was saved late", async () => {
      const messageId = await makeSavedMessage();
      await run([makeMessage(jobFor(messageId, "hard_bounce")).message], DEAD);
      const rows = await db.select().from(suppressions).where(eq(suppressions.accountId, account));
      expect(rows.some((row) => row.reason === "bounce")).toBe(true);
    });

    it("saves news once when the same news is on both queues", async () => {
      const messageId = await makeSavedMessage();
      const job = jobFor(messageId, "complaint");
      await run([makeMessage(job).message], NEWS);
      const late = makeMessage(job);
      await run([late.message], DEAD);
      expect(late.calls).toEqual(["ack"]);
      expect(
        await db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId)),
      ).toHaveLength(1);
    });

    it("acknowledges and drops a body that is not a job, so it is not tried for 16 hours", async () => {
      const one = makeMessage({ nothing: "useful" });
      await run([one.message], DEAD);
      expect(one.calls).toEqual(["ack"]);
    });

    it("does not add a dead-letter flag to the log of the ordinary news queue", async () => {
      const messageId = await makeSavedMessage();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await run([makeMessage(jobFor(messageId, "delivered")).message], NEWS);
      expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).not.toHaveProperty("deadLetter");
      log.mockRestore();
    });
  });
});
