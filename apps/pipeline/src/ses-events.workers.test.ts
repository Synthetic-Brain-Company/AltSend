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

// These tests run the pipeline Worker on the SES news queue, in the real Cloudflare runtime with a
// real Postgres through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.
// No SES setting is given on purpose: saving news must need only the database.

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

const run = (
  messages: JobMessage[],
  environment: ReturnType<typeof makeEnv> = makeEnv(),
  queue: string | undefined = QUEUE,
) =>
  worker.queue({ queue, messages } as unknown as Parameters<typeof worker.queue>[0], environment);

describe("the SES news queue", () => {
  it("is the queue that the settings name", () => {
    expect((env as unknown as { SES_EVENTS_QUEUE_NAME: string }).SES_EVENTS_QUEUE_NAME).toBe(QUEUE);
  });

  it("throws when the database binding is missing, and acknowledges nothing", async () => {
    const { message, calls } = makeMessage({});
    await expect(run([message], makeEnv({ HYPERDRIVE: undefined }))).rejects.toThrow(
      "The HYPERDRIVE binding is not set.",
    );
    expect(calls).toEqual([]);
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
    let account = "";
    let counter = 0;

    beforeAll(async () => {
      const [row] = await db.insert(accounts).values({ name: "Example SES News" }).returning();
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
      const address = `recipient${++counter}@example.org`;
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
      return { messageId: result.messageId, address };
    }
    const jobFor = (messageId: string, type: SesEventJob["type"]): SesEventJob => ({
      messageId,
      type,
      sourceEventId: `ses:${type}:${messageId}`,
      occurredAt: "2026-12-23T12:00:00Z",
    });
    const statusOf = async (id: string) =>
      (await db.select().from(messages).where(eq(messages.id, id)))[0]?.status;
    const eventsOf = (id: string) =>
      db.select().from(emailEvents).where(eq(emailEvents.messageId, id));
    const suppressionsOf = (address: string) =>
      db
        .select()
        .from(suppressions)
        .where(and(eq(suppressions.accountId, account), eq(suppressions.email, address)));

    it("saves a delivery without any SES setting, and acknowledges it", async () => {
      const { messageId } = await makeSavedMessage();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const one = makeMessage(jobFor(messageId, "delivered"));

      await run([one.message]);

      expect(one.calls).toEqual(["ack"]);
      expect(await statusOf(messageId)).toBe("delivered");
      expect(await eventsOf(messageId)).toHaveLength(1);
      // One log line with counts only.
      const line = String(log.mock.calls.at(-1)?.[0]);
      expect(JSON.parse(line)).toEqual({
        event: "ses_events_batch",
        recorded: 1,
        duplicate: 0,
        unknownMessage: 0,
        invalid: 0,
        errors: 0,
      });
      expect(line).not.toContain(messageId);
      log.mockRestore();
    });

    it("suppresses the address after a hard bounce, from our own contact row", async () => {
      const { messageId, address } = await makeSavedMessage();
      const one = makeMessage(jobFor(messageId, "hard_bounce"));
      await run([one.message]);
      expect(one.calls).toEqual(["ack"]);
      expect(await statusOf(messageId)).toBe("bounced");
      const rows = await suppressionsOf(address);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ reason: "bounce", scope: "all" });
    });

    it("suppresses the address after a complaint", async () => {
      const { messageId, address } = await makeSavedMessage();
      await run([makeMessage(jobFor(messageId, "complaint")).message]);
      expect(await statusOf(messageId)).toBe("complained");
      expect((await suppressionsOf(address))[0]?.reason).toBe("complaint");
    });

    it("does not suppress after a soft bounce", async () => {
      const { messageId, address } = await makeSavedMessage();
      await run([makeMessage(jobFor(messageId, "soft_bounce")).message]);
      expect(await suppressionsOf(address)).toEqual([]);
      expect(await eventsOf(messageId)).toHaveLength(1);
    });

    it("saves the same news once, also when it comes twice in one batch", async () => {
      const { messageId } = await makeSavedMessage();
      const first = makeMessage(jobFor(messageId, "delivered"));
      const second = makeMessage(jobFor(messageId, "delivered"));
      await run([first.message, second.message]);
      expect(first.calls).toEqual(["ack"]);
      expect(second.calls).toEqual(["ack"]);
      expect(await eventsOf(messageId)).toHaveLength(1);
      // And again in a later batch.
      await run([makeMessage(jobFor(messageId, "delivered")).message]);
      expect(await eventsOf(messageId)).toHaveLength(1);
    });

    it("does not let a late delivery undo a bounce", async () => {
      const { messageId } = await makeSavedMessage();
      await run([
        makeMessage(jobFor(messageId, "hard_bounce")).message,
        makeMessage(jobFor(messageId, "delivered")).message,
      ]);
      expect(await statusOf(messageId)).toBe("bounced");
    });

    it("acknowledges and drops news for a message that does not exist", async () => {
      const one = makeMessage(jobFor("msg_doesnotexist000000000000", "delivered"));
      await run([one.message]);
      expect(one.calls).toEqual(["ack"]);
      expect(await eventsOf("msg_doesnotexist000000000000")).toEqual([]);
    });

    it("acknowledges and drops a body that is not a job", async () => {
      const one = makeMessage({ accountId: "acc_example", messageId: "msg_example" });
      await run([one.message]);
      expect(one.calls).toEqual(["ack"]);
    });

    it("writes one activity row for the event, with the message ID and no address", async () => {
      const { messageId, address } = await makeSavedMessage();
      await run([makeMessage(jobFor(messageId, "delivered")).message]);
      const rows = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.targetId, messageId),
            eq(activityLogEntries.action, "email.delivered"),
          ),
        );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ accountId: account, actorType: "system" });
      expect(JSON.stringify(rows)).not.toContain(address);
    });

    it("does not treat a batch with no queue name as SES news, even when the setting is not set", async () => {
      // Both are empty, and empty is not a match.
      const { messageId } = await makeSavedMessage();
      const one = makeMessage(jobFor(messageId, "delivered"));
      await expect(
        run([one.message], makeEnv({ SES_EVENTS_QUEUE_NAME: undefined }), undefined),
      ).rejects.toThrow("The setting SES_REGION is not set.");
      await expect(run([one.message], makeEnv({ SES_EVENTS_QUEUE_NAME: "" }), "")).rejects.toThrow(
        "The setting SES_REGION is not set.",
      );
      expect(one.calls).toEqual([]);
      expect(await eventsOf(messageId)).toEqual([]);
    });

    it("does not treat a batch from another queue as SES news", async () => {
      // A batch with no queue name, or another name, goes the old way. That needs the SES
      // settings, which are missing here, so it throws before it touches any message.
      const { messageId } = await makeSavedMessage();
      const one = makeMessage(jobFor(messageId, "delivered"));
      await expect(run([one.message], makeEnv(), "altsend-transactional")).rejects.toThrow(
        "The setting SES_REGION is not set.",
      );
      expect(one.calls).toEqual([]);
      expect(await eventsOf(messageId)).toEqual([]);
    });
  });
});
