import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createR2BodyStore, liftStreamPause, sendTransactional } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";
import type { Job, JobMessage } from "./queue-handler.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";

// The whole chain for an SES account block (D-053), in the real Cloudflare runtime: the Worker, a
// real Postgres through a Hyperdrive binding, R2 and the send limiter. Only SES is faked, because
// a test must never call SES. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  SES_BLOCK_ERROR_TYPES: "AccountSuspendedException,SendingPausedException",
};

type Requeued = { job: Job; options: { delaySeconds?: number } | undefined };

// The Worker's environment: the real bindings, the settings, and a queue that records its sends.
function makeEnv(requeued: Requeued[], overrides: Record<string, unknown> = {}) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: {
      send: async (job: Job, options?: { delaySeconds?: number }) => {
        requeued.push({ job, options });
      },
    },
    ...settings,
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
  worker.queue({ messages } as unknown as Parameters<typeof worker.queue>[0], environment);

describe("an SES account block in the queue Worker", () => {
  it("throws on a missing SES_BLOCK_ERROR_TYPES before it reads any message, with no default", async () => {
    const { message, calls } = makeMessage({ accountId: "acc_a", messageId: "msg_a" });
    const bad = makeEnv([], { SES_BLOCK_ERROR_TYPES: undefined });
    await expect(run([message], bad)).rejects.toThrow(
      "The setting SES_BLOCK_ERROR_TYPES is not set.",
    );
    expect(calls).toEqual([]);
  });

  it("throws on a bad SES_BLOCK_ERROR_TYPES, and never shows its value", async () => {
    const { message, calls } = makeMessage({ accountId: "acc_a", messageId: "msg_a" });
    const bad = makeEnv([], { SES_BLOCK_ERROR_TYPES: "Not Plain 42" });
    const error = await run([message], bad).then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(error)).toContain("SES_BLOCK_ERROR_TYPES");
    expect(String(error)).not.toContain("Not Plain 42");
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
    const realFetch = globalThis.fetch;
    let sesCalls = 0;
    // What the fake SES answers. "blocked" is what SES says when the whole account cannot send.
    let sesAnswer: "accept" | "blocked" = "accept";

    beforeAll(async () => {
      const [row] = await db.insert(accounts).values({ name: "Example Block Worker" }).returning();
      if (!row) throw new Error("Setup failed.");
      account = row.id;
      await db
        .insert(domains)
        .values({ accountId: account, name: "verified.example.com", status: "verified" });
      globalThis.fetch = (async () => {
        sesCalls += 1;
        if (sesAnswer === "blocked") {
          return new Response(JSON.stringify({ message: "The account is suspended." }), {
            status: 400,
            headers: {
              "content-type": "application/json",
              "x-amzn-ErrorType": "AccountSuspendedException:http://internal.amazon.com/",
            },
          });
        }
        return new Response(JSON.stringify({ MessageId: "ses-example-message" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
    });

    afterAll(async () => {
      globalThis.fetch = realFetch;
      await db.delete(streamPauses).where(eq(streamPauses.accountId, account));
      await db.delete(suppressions).where(eq(suppressions.accountId, account));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, account));
      await db.delete(messages).where(eq(messages.accountId, account));
      await db.delete(contacts).where(eq(contacts.accountId, account));
      await db.delete(domains).where(eq(domains.accountId, account));
      await db.delete(accounts).where(eq(accounts.id, account));
      await close();
    });

    async function accept() {
      const result = await sendTransactional(
        db,
        {
          accountId: account,
          actor: { type: "system" },
          from: "hello@verified.example.com",
          to: `person${++counter}@example.org`,
          subject: "Example subject",
          text: "Hello from the block test.",
        },
        { bodies },
      );
      if (!result.ok) throw new Error("Setup failed.");
      return { accountId: account, messageId: result.messageId } satisfies Job;
    }
    const rowOf = async (id: string) => {
      const [row] = await db.select().from(messages).where(eq(messages.id, id));
      if (!row) throw new Error("The message is gone.");
      return row;
    };

    it("pauses the stream, holds the job, and sends it once the pause is lifted", async () => {
      await runInDurableObject(
        env.SEND_LIMITER.getByName(SEND_LIMITER_NAME),
        async (_object, state) => {
          await state.storage.deleteAll();
        },
      );
      const job = await accept();
      sesAnswer = "blocked";
      try {
        const requeued: Requeued[] = [];
        const first = makeMessage(job);
        const before = sesCalls;

        await run([first.message], makeEnv(requeued));

        // SES was asked once. The job lives on as a new delayed job. The email is not failed.
        expect(sesCalls - before).toBe(1);
        expect(first.calls).toEqual(["ack"]);
        expect(requeued).toEqual([{ job, options: { delaySeconds: 60 } }]);
        expect(await rowOf(job.messageId)).toMatchObject({
          status: "queued",
          sendingStartedAt: null,
          failureCode: null,
        });
        const [pause] = await db
          .select()
          .from(streamPauses)
          .where(eq(streamPauses.accountId, account));
        expect(pause).toMatchObject({
          stream: "transactional",
          reason: "ses_block",
          liftedAt: null,
        });

        // While the stream is paused, a held job does not call SES again.
        const second = makeMessage(job);
        await run([second.message], makeEnv([]));
        expect(sesCalls - before).toBe(1);

        // New mail is refused at the door while the stream is paused.
        const refused = await sendTransactional(
          db,
          {
            accountId: account,
            actor: { type: "system" },
            from: "hello@verified.example.com",
            to: "person-new@example.org",
            subject: "Example subject",
            text: "Hello.",
          },
          { bodies },
        );
        expect(refused).toMatchObject({ ok: false, error: { code: "stream_paused" } });

        // SES works again and an owner lifts the pause. The held job sends the email.
        sesAnswer = "accept";
        await liftStreamPause(
          db,
          { kind: "person", accountId: account, userId: "usr_exampleowner", role: "owner" },
          { stream: "transactional" },
        );
        const third = makeMessage(job);
        await run([third.message], makeEnv([]));
        expect(third.calls).toEqual(["ack"]);
        expect(await rowOf(job.messageId)).toMatchObject({
          status: "sent",
          sesMessageId: "ses-example-message",
        });
      } finally {
        sesAnswer = "accept";
      }
    });
  });
});
