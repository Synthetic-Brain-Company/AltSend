import { env } from "cloudflare:workers";
import { createR2BodyStore, sendTransactional } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  streamPauses,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";
import { type Job, type JobMessage, parseJob } from "./queue-handler.js";

// These tests run the sweep in the real Cloudflare runtime, with a real Postgres through a
// Hyperdrive binding. The queue is a fake that records what it was given. Needs a migrated
// Postgres: set DATABASE_URL (see `pnpm test:db`).

const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  // One test here runs the queue Worker, which needs this setting (D-053).
  SES_BLOCK_ERROR_TYPES: "AccountSuspendedException,SendingPausedException",
  SWEEP_MIN_AGE_MS: "900000",
  SWEEP_BATCH_SIZE: "500",
  STUCK_CLAIM_MIN_AGE_MS: "900000",
  // The timer also runs the auto-pause job (D-049), which needs this setting.
  AUTO_PAUSE_LOOKBACK_MS: "900000",
};

const MINUTE = 60_000;

type Recorded = { batches: Job[][]; sends: { job: Job; options: unknown }[] };

function makeEnv(recorded: Recorded, overrides: Record<string, unknown> = {}) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: {
      send: async (job: Job, options?: unknown) => {
        recorded.sends.push({ job, options });
      },
      sendBatch: async (list: { body: Job }[]) => {
        recorded.batches.push(list.map((entry) => entry.body));
      },
    },
    ...settings,
    ...overrides,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}

const newRecorded = (): Recorded => ({ batches: [], sends: [] });
const sweep = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the sweep", () => {
  describe("with a bad setup", () => {
    it.each(["SWEEP_MIN_AGE_MS", "SWEEP_BATCH_SIZE", "STUCK_CLAIM_MIN_AGE_MS"])(
      "throws when %s is missing, and queues nothing",
      async (name) => {
        const recorded = newRecorded();
        await expect(sweep(makeEnv(recorded, { [name]: undefined }))).rejects.toThrow(
          `The setting ${name} is not set.`,
        );
        expect(recorded.batches).toEqual([]);
      },
    );

    it("throws when the age is not larger than the waits, and queues nothing", async () => {
      const recorded = newRecorded();
      await expect(sweep(makeEnv(recorded, { SWEEP_MIN_AGE_MS: "60000" }))).rejects.toThrow(
        "The setting SWEEP_MIN_AGE_MS must be larger than",
      );
      expect(recorded.batches).toEqual([]);
    });

    it("throws when the HYPERDRIVE binding is missing", async () => {
      await expect(sweep(makeEnv(newRecorded(), { HYPERDRIVE: undefined }))).rejects.toThrow(
        "The HYPERDRIVE binding is not set.",
      );
    });
  });

  describe("with a real database", () => {
    const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
      .HYPERDRIVE?.connectionString;
    if (connectionString === undefined) {
      throw new Error(
        "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
      );
    }
    const { db, close } = createDb(connectionString);
    const bodies = createR2BodyStore(env.BODIES);
    const accountIds: string[] = [];
    let account = "";
    let counter = 0;

    // Saves a message through the real send function, then sets its times.
    const make = async (changes: Partial<typeof messages.$inferInsert> = {}) => {
      const result = await sendTransactional(
        db,
        {
          accountId: account,
          actor: { type: "system" },
          from: "hello@verified.example.com",
          to: `person${++counter}@example.org`,
          subject: "Example subject",
          text: "Hello from the sweep test.",
        },
        { bodies },
      );
      if (!result.ok) throw new Error("Setup failed.");
      await db
        .update(messages)
        .set({ createdAt: new Date(Date.now() - 60 * MINUTE), ...changes })
        .where(eq(messages.id, result.messageId));
      return result.messageId;
    };
    const rowOf = async (id: string) => {
      const [row] = await db.select().from(messages).where(eq(messages.id, id));
      return row;
    };
    // The jobs that this test file made, from whatever the sweep queued.
    const mine = (recorded: Recorded) =>
      recorded.batches.flat().filter((job) => job.accountId === account);

    beforeAll(async () => {
      const [row] = await db.insert(accounts).values({ name: "Example Sweep Worker" }).returning();
      if (!row) throw new Error("Setup failed.");
      account = row.id;
      accountIds.push(row.id);
      await db
        .insert(domains)
        .values({ accountId: account, name: "verified.example.com", status: "verified" });
    });

    afterAll(async () => {
      for (const id of accountIds) {
        await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
        await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
        await db.delete(messages).where(eq(messages.accountId, id));
        await db.delete(contacts).where(eq(contacts.accountId, id));
        await db.delete(domains).where(eq(domains.accountId, id));
        await db.delete(accounts).where(eq(accounts.id, id));
      }
      await close();
    });

    it("queues a saved email that no job has reached, as a job the queue Worker can read, and stamps it", async () => {
      const lost = await make();
      const recorded = newRecorded();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      await sweep(makeEnv(recorded));

      const jobs = mine(recorded);
      expect(jobs).toEqual([{ accountId: account, messageId: lost }]);
      // It is the same two-ID job that the door sends, and the queue Worker accepts it.
      expect(parseJob(jobs[0])).toEqual({ accountId: account, messageId: lost });
      expect((await rowOf(lost))?.lastQueuedAt).not.toBeNull();
      // Counts only in the log.
      const line = String(log.mock.calls.at(-1)?.[0]);
      expect(JSON.parse(line)).toEqual({
        event: "sweep",
        failedStuck: expect.any(Number),
        found: expect.any(Number),
        queued: expect.any(Number),
      });
      expect(line).not.toContain(lost);
      log.mockRestore();
    });

    it("does not queue the same message again on the next run", async () => {
      const lost = await make();
      const first = newRecorded();
      await sweep(makeEnv(first));
      expect(mine(first).map((job) => job.messageId)).toContain(lost);
      const second = newRecorded();
      await sweep(makeEnv(second));
      expect(mine(second).map((job) => job.messageId)).not.toContain(lost);
    });

    it("leaves a new email, a claimed email and a finished email alone", async () => {
      const fresh = await make({ createdAt: new Date() });
      const claimed = await make({ sendingStartedAt: new Date(Date.now() - 5 * MINUTE) });
      const sent = await make({ status: "sent" });
      const recorded = newRecorded();
      await sweep(makeEnv(recorded));
      const ids = mine(recorded).map((job) => job.messageId);
      for (const id of [fresh, claimed, sent]) expect(ids).not.toContain(id);
    });

    it("fails a claim that nobody finished, and leaves a recent claim alone", async () => {
      const stuck = await make({ sendingStartedAt: new Date(Date.now() - 60 * MINUTE) });
      const working = await make({ sendingStartedAt: new Date(Date.now() - 5 * MINUTE) });
      const recorded = newRecorded();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      await sweep(makeEnv(recorded));

      expect(await rowOf(stuck)).toMatchObject({
        status: "failed",
        failureCode: "outcome_unknown",
      });
      expect((await rowOf(working))?.status).toBe("queued");
      // A failed claim is not queued again: nothing may send it a second time.
      const ids = mine(recorded).map((job) => job.messageId);
      expect(ids).not.toContain(stuck);
      expect(ids).not.toContain(working);
      const line = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
      expect(line.failedStuck).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(line)).not.toContain(stuck);
      log.mockRestore();
    });

    it("fails the stuck claims even when the queue is down", async () => {
      const stuck = await make({ sendingStartedAt: new Date(Date.now() - 60 * MINUTE) });
      const lost = await make();
      const down = makeEnv(newRecorded(), {
        TRANSACTIONAL_QUEUE: {
          sendBatch: async () => {
            throw new Error("The queue is down.");
          },
        },
      });
      await expect(sweep(down)).rejects.toThrow("The queue is down.");
      expect((await rowOf(stuck))?.status).toBe("failed");
      expect((await rowOf(lost))?.lastQueuedAt).toBeNull();
    });

    it("queues no more than the batch size in one run, and the rest on a later run", async () => {
      const ids = [await make(), await make(), await make()];
      const first = newRecorded();
      await sweep(makeEnv(first, { SWEEP_BATCH_SIZE: "2" }));
      const firstIds = first.batches.flat().map((job) => job.messageId);
      expect(firstIds).toHaveLength(2);
      const second = newRecorded();
      await sweep(makeEnv(second, { SWEEP_BATCH_SIZE: "500" }));
      const secondIds = second.batches.flat().map((job) => job.messageId);
      expect([...firstIds, ...secondIds].filter((id) => ids.includes(id)).sort()).toEqual(
        [...ids].sort(),
      );
    });

    it("does not stamp a message when the queue refuses it, and queues it on the next run", async () => {
      const lost = await make();
      const down = makeEnv(newRecorded(), {
        TRANSACTIONAL_QUEUE: {
          sendBatch: async () => {
            throw new Error("The queue is down.");
          },
        },
      });
      await expect(sweep(down)).rejects.toThrow("The queue is down.");
      expect((await rowOf(lost))?.lastQueuedAt).toBeNull();

      const recorded = newRecorded();
      await sweep(makeEnv(recorded));
      expect(mine(recorded).map((job) => job.messageId)).toContain(lost);
    });

    it("never sweeps a held message: the queue Worker stamps it each time it holds the job", async () => {
      // An old message on a stream that is paused. The queue Worker holds its job.
      const held = await make();
      const [pause] = await db
        .insert(streamPauses)
        .values({ accountId: account, stream: "transactional", reason: "bounce_rate" })
        .returning();
      if (!pause) throw new Error("Setup failed.");
      try {
        const calls: string[] = [];
        const message: JobMessage = {
          body: { accountId: account, messageId: held },
          ack: () => {
            calls.push("ack");
          },
          retry: () => {
            calls.push("retry");
          },
        };
        const requeued = newRecorded();
        await worker.queue(
          { messages: [message] } as unknown as Parameters<typeof worker.queue>[0],
          makeEnv(requeued) as unknown as Parameters<typeof worker.queue>[1],
        );
        expect(calls).toEqual(["ack"]);
        expect(requeued.sends).toHaveLength(1);
        expect((await rowOf(held))?.lastQueuedAt).not.toBeNull();

        // The sweep leaves it alone, so it does not add a second job.
        const recorded = newRecorded();
        await sweep(makeEnv(recorded));
        expect(mine(recorded).map((job) => job.messageId)).not.toContain(held);

        // If the held job is lost (the stamp gets old), the sweep puts a job back.
        await db
          .update(messages)
          .set({ lastQueuedAt: new Date(Date.now() - 30 * MINUTE) })
          .where(eq(messages.id, held));
        const later = newRecorded();
        await sweep(makeEnv(later));
        expect(mine(later).map((job) => job.messageId)).toContain(held);
      } finally {
        await db.delete(streamPauses).where(eq(streamPauses.id, pause.id));
      }
    });
  });
});
