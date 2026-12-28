import { env } from "cloudflare:workers";
import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  streamPauses,
} from "@altsend/db";
import { afterAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";
import type { Job } from "./queue-handler.js";

// These tests run the auto-pause job in the real Cloudflare runtime, with a real Postgres through
// a Hyperdrive binding. The job is started the way the timer starts it, through `scheduled`. The
// queue is a fake that records what it was given. Needs a migrated Postgres: set DATABASE_URL
// (see `pnpm test:db`).

const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  SWEEP_MIN_AGE_MS: "900000",
  SWEEP_BATCH_SIZE: "500",
  STUCK_CLAIM_MIN_AGE_MS: "900000",
  AUTO_PAUSE_LOOKBACK_MS: "900000",
};

const MINUTE = 60_000;

type Recorded = { batches: Job[][] };

function makeEnv(recorded: Recorded, overrides: Record<string, unknown> = {}) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: {
      send: async () => {},
      sendBatch: async (list: { body: Job }[]) => {
        recorded.batches.push(list.map((entry) => entry.body));
      },
    },
    ...settings,
    ...overrides,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}

const newRecorded = (): Recorded => ({ batches: [] });
const runTimer = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the auto-pause job", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  let eventCounter = 0;

  type Setup = { accountId: string; domainId: string; contactId: string };

  async function makeAccount(): Promise<Setup> {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Auto Pause ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `reader${counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id, contactId: contact.id };
  }

  // Adds mail that SES took `ageMinutes` ago, and hard bounces or complaints saved at the same
  // time, on the first messages. Returns the message IDs.
  async function addMail(
    setup: Setup,
    options: {
      stream?: "transactional" | "marketing";
      emails: number;
      hardBounces?: number;
      complaints?: number;
      ageMinutes?: number;
    },
  ) {
    const at = new Date(Date.now() - (options.ageMinutes ?? 1) * MINUTE);
    const rows = await db
      .insert(messages)
      .values(
        Array.from({ length: options.emails }, () => ({
          accountId: setup.accountId,
          domainId: setup.domainId,
          contactId: setup.contactId,
          stream: options.stream ?? ("transactional" as const),
          fromAddress: "hello@verified.example.com",
          subject: "Example subject",
          status: "sent" as const,
          sentAt: at,
          createdAt: at,
        })),
      )
      .returning({ id: messages.id });
    const ids = rows.map((row) => row.id);
    const hardBounces = options.hardBounces ?? 0;
    const complaints = options.complaints ?? 0;
    const events = [
      ...ids.slice(0, hardBounces).map((id) => ({ id, type: "hard_bounce" as const })),
      ...ids.slice(hardBounces, hardBounces + complaints).map((id) => ({
        id,
        type: "complaint" as const,
      })),
    ];
    if (events.length > 0) {
      await db.insert(emailEvents).values(
        events.map((event) => ({
          accountId: setup.accountId,
          messageId: event.id,
          type: event.type,
          sourceEventId: `auto-pause-worker-${++eventCounter}`,
          occurredAt: at,
          createdAt: at,
        })),
      );
    }
    return ids;
  }

  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));

  // The JSON lines the job wrote, by event name.
  const lines = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.flatMap((call) => {
      try {
        return [JSON.parse(String(call[0])) as Record<string, unknown> & { event: string }];
      } catch {
        return [];
      }
    });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("pausing", () => {
    it("pauses a transactional stream at 4% hard bounces in the latest 200 emails, and logs it", async () => {
      const setup = await makeAccount();
      await addMail(setup, { emails: 200, hardBounces: 8 });
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      await runTimer(makeEnv(newRecorded()));

      const pauses = await pausesOf(setup.accountId);
      expect(pauses).toHaveLength(1);
      expect(pauses[0]).toMatchObject({
        stream: "transactional",
        reason: "bounce_rate",
        liftedAt: null,
      });
      // The activity log names the pause by ID, and the actor is the system.
      expect(await logOf(setup.accountId)).toMatchObject([
        {
          action: "stream.paused.transactional",
          actorType: "system",
          targetType: "stream_pause",
          targetId: pauses[0]?.id,
        },
      ]);
      // The counts line has numbers only. It does not name this account.
      const line = lines(log).find((entry) => entry.event === "auto_pause");
      expect(line).toEqual({
        event: "auto_pause",
        checked: expect.any(Number),
        newlyPaused: expect.any(Number),
        alreadyPaused: expect.any(Number),
        failed: 0,
      });
      expect(Number(line?.newlyPaused)).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(log.mock.calls)).not.toContain(setup.accountId);
      log.mockRestore();
    });

    it("does not pause just under the limit: 7 hard bounces in 200 emails is 3.5%", async () => {
      const setup = await makeAccount();
      await addMail(setup, { emails: 200, hardBounces: 7 });
      await runTimer(makeEnv(newRecorded()));
      expect(await pausesOf(setup.accountId)).toEqual([]);
    });

    it("does not pause a small stream, even when every email bounced", async () => {
      const setup = await makeAccount();
      await addMail(setup, { emails: 10, hardBounces: 10 });
      await runTimer(makeEnv(newRecorded()));
      expect(await pausesOf(setup.accountId)).toEqual([]);
    });

    it("pauses a marketing stream on complaints, and leaves the transactional stream running", async () => {
      const setup = await makeAccount();
      // 1 complaint in 1,000 marketing emails is 0.1%, over the 0.08% limit.
      await addMail(setup, { stream: "marketing", emails: 1000, complaints: 1 });
      await addMail(setup, { stream: "transactional", emails: 5 });

      await runTimer(makeEnv(newRecorded()));

      const pauses = await pausesOf(setup.accountId);
      expect(pauses.map((pause) => [pause.stream, pause.reason])).toEqual([
        ["marketing", "complaint_rate"],
      ]);
    });

    it("pauses only the account that went bad", async () => {
      const bad = await makeAccount();
      const fine = await makeAccount();
      await addMail(bad, { emails: 200, hardBounces: 8 });
      await addMail(fine, { emails: 200, hardBounces: 0 });
      await runTimer(makeEnv(newRecorded()));
      expect(await pausesOf(bad.accountId)).toHaveLength(1);
      expect(await pausesOf(fine.accountId)).toEqual([]);
    });

    it("pauses a stream because of a complaint that came in late, for an email sent long ago", async () => {
      const setup = await makeAccount();
      // 1,000 emails sent 3 hours ago, outside the lookback. Then 1 complaint saved just now.
      const ids = await addMail(setup, { stream: "marketing", emails: 1000, ageMinutes: 180 });
      await db.insert(emailEvents).values({
        accountId: setup.accountId,
        messageId: ids[0] as string,
        type: "complaint",
        sourceEventId: `auto-pause-worker-${++eventCounter}`,
        occurredAt: new Date(Date.now() - 2 * MINUTE),
        createdAt: new Date(Date.now() - MINUTE),
      });
      await runTimer(makeEnv(newRecorded()));
      expect((await pausesOf(setup.accountId)).map((pause) => pause.stream)).toEqual(["marketing"]);
    });
  });

  describe("running again", () => {
    it("finds the first pause on the second run, and keeps one pause and one log entry", async () => {
      const setup = await makeAccount();
      await addMail(setup, { emails: 200, hardBounces: 8 });
      await runTimer(makeEnv(newRecorded()));
      const first = await pausesOf(setup.accountId);

      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await runTimer(makeEnv(newRecorded()));
      const line = lines(log).find((entry) => entry.event === "auto_pause");
      log.mockRestore();

      expect(await pausesOf(setup.accountId)).toEqual(first);
      expect(await logOf(setup.accountId)).toHaveLength(1);
      expect(Number(line?.alreadyPaused)).toBeGreaterThanOrEqual(1);
    });
  });

  describe("which streams it looks at", () => {
    it("does not look at a stream with no news within the lookback", async () => {
      const setup = await makeAccount();
      // Bad numbers, but all of it is an hour old and nothing new came in.
      await addMail(setup, { emails: 200, hardBounces: 8, ageMinutes: 60 });
      await runTimer(makeEnv(newRecorded()));
      expect(await pausesOf(setup.accountId)).toEqual([]);
    });

    it("looks further back when the lookback setting is longer", async () => {
      const setup = await makeAccount();
      await addMail(setup, { emails: 200, hardBounces: 8, ageMinutes: 60 });
      await runTimer(makeEnv(newRecorded(), { AUTO_PAUSE_LOOKBACK_MS: String(2 * 60 * MINUTE) }));
      expect(await pausesOf(setup.accountId)).toHaveLength(1);
    });
  });

  describe("beside the sweep", () => {
    // A saved email that no job has reached, which the sweep puts back on the queue.
    async function addLostEmail(setup: Setup) {
      const at = new Date(Date.now() - 60 * MINUTE);
      const [row] = await db
        .insert(messages)
        .values({
          accountId: setup.accountId,
          domainId: setup.domainId,
          contactId: setup.contactId,
          stream: "transactional",
          fromAddress: "hello@verified.example.com",
          subject: "Example subject",
          status: "queued",
          createdAt: at,
        })
        .returning({ id: messages.id });
      if (!row) throw new Error("Setup failed.");
      return row.id;
    }
    const queued = (recorded: Recorded) => recorded.batches.flat().map((job) => job.messageId);

    it("runs the auto-pause job before the sweep, and the sweep line is the last one logged", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await runTimer(makeEnv(newRecorded()));
      const events = lines(log).map((entry) => entry.event);
      log.mockRestore();
      expect(events.indexOf("auto_pause")).toBeGreaterThanOrEqual(0);
      expect(events.indexOf("auto_pause")).toBeLessThan(events.indexOf("sweep"));
      expect(events.at(-1)).toBe("sweep");
    });

    it("still sweeps when the auto-pause setting is missing, and names that setting", async () => {
      const setup = await makeAccount();
      const lost = await addLostEmail(setup);
      const recorded = newRecorded();
      const failure = await runTimer(makeEnv(recorded, { AUTO_PAUSE_LOOKBACK_MS: undefined })).then(
        () => "",
        (error: unknown) => String(error),
      );
      expect(failure).toContain("The setting AUTO_PAUSE_LOOKBACK_MS is not set.");
      // One failed job is reported as it is. "Both" is only for two failed jobs.
      expect(failure).not.toContain("Both scheduled jobs failed.");
      expect(queued(recorded)).toContain(lost);
    });

    it("still pauses when a sweep setting is bad, and names that setting", async () => {
      const setup = await makeAccount();
      await addMail(setup, { emails: 200, hardBounces: 8 });
      await expect(
        runTimer(makeEnv(newRecorded(), { SWEEP_BATCH_SIZE: undefined })),
      ).rejects.toThrow("The setting SWEEP_BATCH_SIZE is not set.");
      expect(await pausesOf(setup.accountId)).toHaveLength(1);
    });

    it("still pauses when the queue is down", async () => {
      const setup = await makeAccount();
      await addMail(setup, { emails: 200, hardBounces: 8 });
      await addLostEmail(setup);
      const down = makeEnv(newRecorded(), {
        TRANSACTIONAL_QUEUE: {
          sendBatch: async () => {
            throw new Error("The queue is down.");
          },
        },
      });
      await expect(runTimer(down)).rejects.toThrow("The queue is down.");
      expect(await pausesOf(setup.accountId)).toHaveLength(1);
    });

    it("names both settings when both jobs fail", async () => {
      const failure = await runTimer(
        makeEnv(newRecorded(), { AUTO_PAUSE_LOOKBACK_MS: undefined, SWEEP_BATCH_SIZE: undefined }),
      ).then(
        () => "",
        (error: unknown) => String(error),
      );
      expect(failure).toContain("Both scheduled jobs failed.");
      expect(failure).toContain("The setting AUTO_PAUSE_LOOKBACK_MS is not set.");
      expect(failure).toContain("The setting SWEEP_BATCH_SIZE is not set.");
    });

    it("fails when the Hyperdrive binding is missing", async () => {
      await expect(runTimer(makeEnv(newRecorded(), { HYPERDRIVE: undefined }))).rejects.toThrow(
        "The HYPERDRIVE binding is not set.",
      );
    });
  });
});
