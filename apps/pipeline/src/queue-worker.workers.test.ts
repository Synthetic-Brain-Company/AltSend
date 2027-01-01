import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createR2BodyStore, type SendTransactionalInput, sendTransactional } from "@altsend/core";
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

// These tests run the whole chain in the real Cloudflare runtime: the Worker, a real Postgres
// through a Hyperdrive binding, R2, and the send limiter object. Only SES is faked, because a
// test must never call SES. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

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

describe("the queue Worker", () => {
  describe("with a bad setup", () => {
    it("throws on a missing SES setting before it reads any message", async () => {
      const { message, calls } = makeMessage({ accountId: "acc_a", messageId: "msg_a" });
      const bad = makeEnv([], { SES_SECRET_ACCESS_KEY: undefined });
      await expect(run([message], bad)).rejects.toThrow(
        "The setting SES_SECRET_ACCESS_KEY is not set.",
      );
      expect(calls).toEqual([]);
    });

    it("throws on a missing wait setting, with no default", async () => {
      const { message, calls } = makeMessage({ accountId: "acc_a", messageId: "msg_a" });
      const bad = makeEnv([], { PAUSED_RETRY_AFTER_MS: undefined });
      await expect(run([message], bad)).rejects.toThrow(
        "The setting PAUSED_RETRY_AFTER_MS is not set.",
      );
      expect(calls).toEqual([]);
    });

    it("throws when the database binding is missing, and shows no secret", async () => {
      const { message, calls } = makeMessage({ accountId: "acc_a", messageId: "msg_a" });
      const bad = makeEnv([], { HYPERDRIVE: undefined });
      const error = await run([message], bad).then(
        () => null,
        (e: unknown) => e,
      );
      expect(String(error)).toContain("The HYPERDRIVE binding is not set.");
      expect(String(error)).not.toContain("example-secret-access-key");
      expect(calls).toEqual([]);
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
    let counter = 0;
    let account = "";
    const realFetch = globalThis.fetch;
    const sesCalls: { url: string; method: string; payload: unknown; authorization: string }[] = [];
    // What the fake SES answers. "refuse" is what SES says when it does not accept our key.
    let sesAnswer: "accept" | "refuse" = "accept";

    beforeAll(async () => {
      const [row] = await db.insert(accounts).values({ name: "Example Queue Worker" }).returning();
      if (!row) throw new Error("Setup failed.");
      account = row.id;
      accountIds.push(row.id);
      await db
        .insert(domains)
        .values({ accountId: account, name: "verified.example.com", status: "verified" });
      // SES is faked here. The Worker's call to SES is a plain `fetch`.
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        sesCalls.push({
          url: request.url,
          method: request.method,
          payload: JSON.parse(await request.text()),
          authorization: request.headers.get("authorization") ?? "",
        });
        if (sesAnswer === "refuse") {
          return new Response(
            JSON.stringify({ message: "The security token included in the request is invalid." }),
            { status: 403, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ MessageId: "ses-example-message" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
    });

    afterAll(async () => {
      globalThis.fetch = realFetch;
      for (const id of accountIds) {
        await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
        await db.delete(suppressions).where(eq(suppressions.accountId, id));
        await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
        await db.delete(messages).where(eq(messages.accountId, id));
        await db.delete(contacts).where(eq(contacts.accountId, id));
        await db.delete(domains).where(eq(domains.accountId, id));
        await db.delete(accounts).where(eq(accounts.id, id));
      }
      await close();
    });

    // Accepts one email the way the API will, so the message row and the R2 body are real.
    async function accept(overrides: Partial<SendTransactionalInput> = {}) {
      const result = await sendTransactional(
        db,
        {
          accountId: account,
          actor: { type: "system" },
          from: "hello@verified.example.com",
          to: `person${++counter}@example.org`,
          subject: "Example subject",
          text: "Hello from the queue test.",
          ...overrides,
        },
        { bodies },
      );
      if (!result.ok) throw new Error("Setup failed.");
      return { job: { accountId: account, messageId: result.messageId } satisfies Job };
    }

    const rowOf = async (id: string) => {
      const [row] = await db.select().from(messages).where(eq(messages.id, id));
      if (!row) throw new Error("The message is gone.");
      return row;
    };

    it("drops a job that is not valid, without opening a query", async () => {
      const { message, calls } = makeMessage({ accountId: "../x", messageId: "msg_a" });
      await run([message], makeEnv([]));
      expect(calls).toEqual(["ack"]);
    });

    it("sends one email, records it, and does not send it again for a repeat job", async () => {
      const { job } = await accept();
      const requeued: Requeued[] = [];
      const first = makeMessage(job);
      const before = sesCalls.length;

      await run([first.message], makeEnv(requeued));

      expect(first.calls).toEqual(["ack"]);
      expect(requeued).toEqual([]);
      const calls = sesCalls.slice(before);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        url: "https://email.us-east-1.amazonaws.com/v2/email/outbound-emails",
        method: "POST",
      });
      // The request is signed with our key and region, and the secret is not in it.
      expect(calls[0]?.authorization).toContain("Credential=example-access-key-id/");
      expect(calls[0]?.authorization).toContain("/us-east-1/ses/");
      expect(JSON.stringify(calls[0])).not.toContain("example-secret-access-key");
      // The configuration set, so events come back. The message ID tag, so they match our row.
      const payload = calls[0]?.payload as {
        ConfigurationSetName: string;
        EmailTags: { Name: string; Value: string }[];
        Content: { Raw: { Data: string } };
      };
      expect(payload.ConfigurationSetName).toBe("example-config-set");
      expect(payload.EmailTags).toEqual([{ Name: "message_id", Value: job.messageId }]);
      // The email was built from the row and the body that was read back from R2.
      const mime = atob(payload.Content.Raw.Data);
      expect(mime).toContain("From: hello@verified.example.com");
      expect(mime).toContain("Subject: Example subject");
      const encodedBody = mime.split("\r\n\r\n")[1] ?? "";
      expect(atob(encodedBody.replace(/\s+/g, ""))).toBe("Hello from the queue test.");
      expect(await rowOf(job.messageId)).toMatchObject({
        status: "sent",
        sesMessageId: "ses-example-message",
      });

      // The queue can deliver a job twice. The second one must send nothing.
      const second = makeMessage(job);
      await run([second.message], makeEnv(requeued));
      expect(second.calls).toEqual(["ack"]);
      expect(sesCalls.length - before).toBe(1);
    });

    it("holds jobs when the limiter has no slot, with the wait the limiter gave", async () => {
      // Start with a fresh limiter: a burst of 3 slots, and almost no refill. The marketing cap in
      // the test settings is 2, so exactly 3 sends also shows that transactional mail ignores it.
      await runInDurableObject(
        env.SEND_LIMITER.getByName(SEND_LIMITER_NAME),
        async (_object, state) => {
          await state.storage.deleteAll();
        },
      );
      const jobs = [];
      for (let i = 0; i < 5; i += 1) jobs.push((await accept()).job);
      const requeued: Requeued[] = [];
      const items = jobs.map((job) => makeMessage(job));
      const before = sesCalls.length;

      await run(
        items.map((item) => item.message),
        makeEnv(requeued),
      );

      expect(sesCalls.length - before).toBe(3);
      expect(requeued).toHaveLength(2);
      // Every job is acknowledged: a sent one is done, and a held one lives on as a new job.
      for (const item of items) expect(item.calls).toEqual(["ack"]);
      for (const entry of requeued) {
        // The limiter says to wait about 1000 seconds, and the Worker passes that on.
        expect(entry.options?.delaySeconds).toBeGreaterThan(1);
        const held = await rowOf(entry.job.messageId);
        expect(held).toMatchObject({ status: "queued", sendingStartedAt: null });
      }
    });

    it("holds a job when SES refuses our key, and sends it after the key works (D-033)", async () => {
      await runInDurableObject(
        env.SEND_LIMITER.getByName(SEND_LIMITER_NAME),
        async (_object, state) => {
          await state.storage.deleteAll();
        },
      );
      const { job } = await accept();
      sesAnswer = "refuse";
      try {
        const requeued: Requeued[] = [];
        const first = makeMessage(job);
        const before = sesCalls.length;

        await run([first.message], makeEnv(requeued));

        // SES was asked once. The job lives on as a new delayed job. The message is not failed.
        expect(sesCalls.length - before).toBe(1);
        expect(first.calls).toEqual(["ack"]);
        expect(requeued).toEqual([{ job, options: { delaySeconds: 5 } }]);
        expect(await rowOf(job.messageId)).toMatchObject({
          status: "queued",
          sendingStartedAt: null,
          failureCode: null,
        });

        // The key works again. The held job, run again, sends the email.
        sesAnswer = "accept";
        const second = makeMessage(job);
        await run([second.message], makeEnv([]));
        expect(second.calls).toEqual(["ack"]);
        expect(await rowOf(job.messageId)).toMatchObject({
          status: "sent",
          sesMessageId: "ses-example-message",
        });
      } finally {
        sesAnswer = "accept";
      }
    });

    it("holds a job while the stream is paused: a new delayed job, no SES call", async () => {
      const { job } = await accept();
      const [pause] = await db
        .insert(streamPauses)
        .values({ accountId: account, stream: "transactional", reason: "bounce_rate" })
        .returning();
      if (!pause) throw new Error("Setup failed.");
      try {
        const requeued: Requeued[] = [];
        const { message, calls } = makeMessage(job);
        const before = sesCalls.length;

        await run([message], makeEnv(requeued));

        expect(calls).toEqual(["ack"]);
        expect(requeued).toEqual([{ job, options: { delaySeconds: 60 } }]);
        expect(sesCalls.length).toBe(before);
        expect(await rowOf(job.messageId)).toMatchObject({ status: "queued" });
        // The sweep must see that a job is on its way (D-036).
        expect((await rowOf(job.messageId))?.lastQueuedAt).not.toBeNull();
      } finally {
        await db.delete(streamPauses).where(eq(streamPauses.id, pause.id));
      }
    });

    it("fails a job whose address is suppressed, and sends nothing", async () => {
      const to = `suppressed${++counter}@example.org`;
      const { job } = await accept({ to });
      await db
        .insert(suppressions)
        .values({ accountId: account, email: to, reason: "bounce", scope: "all" });
      const requeued: Requeued[] = [];
      const { message, calls } = makeMessage(job);
      const before = sesCalls.length;

      await run([message], makeEnv(requeued));

      expect(calls).toEqual(["ack"]);
      expect(requeued).toEqual([]);
      expect(sesCalls.length).toBe(before);
      expect(await rowOf(job.messageId)).toMatchObject({
        status: "failed",
        failureCode: "recipient_suppressed",
      });
    });

    it("keeps the job for a retry when the database cannot be reached", async () => {
      const { job } = await accept();
      const { message, calls } = makeMessage(job);
      const broken = makeEnv([], {
        HYPERDRIVE: { connectionString: "postgres://nobody:nothing@127.0.0.1:1/none" },
      });
      await run([message], broken);
      expect(calls).toEqual(["retry"]);
      expect(await rowOf(job.messageId)).toMatchObject({ status: "queued" });
    });

    describe("with the test outbox (D-143)", () => {
      const NO_SES = {
        SES_REGION: undefined,
        SES_ACCESS_KEY_ID: undefined,
        SES_SECRET_ACCESS_KEY: undefined,
        SES_CONFIGURATION_SET: undefined,
      };
      const outboxKey = (messageId: string) => `test-outbox/${messageId}.eml`;
      const saved: string[] = [];
      // A fresh limiter, so an earlier test cannot leave it without a free slot.
      const freshLimiter = () =>
        runInDurableObject(
          env.SEND_LIMITER.getByName(SEND_LIMITER_NAME),
          async (_object, state) => {
            await state.storage.deleteAll();
          },
        );
      afterAll(async () => {
        for (const key of saved) await env.BODIES.delete(key);
      });

      it("saves the email in the outbox and marks it sent, with no SES setting and no call to SES", async () => {
        await freshLimiter();
        const { job } = await accept({ subject: "Outbox subject", text: "Hello from the outbox." });
        saved.push(outboxKey(job.messageId));
        const { message, calls } = makeMessage(job);
        const before = sesCalls.length;

        await run([message], makeEnv([], { ...NO_SES, ENV: "test" }));

        expect(calls).toEqual(["ack"]);
        expect(sesCalls.length).toBe(before);
        expect(await rowOf(job.messageId)).toMatchObject({
          status: "sent",
          sesMessageId: `test-${job.messageId}`,
        });
        const object = await env.BODIES.get(outboxKey(job.messageId));
        const mime = (await object?.text()) ?? "";
        expect(mime).toContain("From: hello@verified.example.com");
        expect(mime).toContain("Subject: Outbox subject");
        const encodedBody = mime.split("\r\n\r\n")[1] ?? "";
        expect(atob(encodedBody.replace(/\s+/g, ""))).toBe("Hello from the outbox.");
      });

      it("keeps one saved email, and sends nothing more, for a repeat job", async () => {
        await freshLimiter();
        const { job } = await accept();
        saved.push(outboxKey(job.messageId));
        const test = makeEnv([], { ...NO_SES, ENV: "test" });
        await run([makeMessage(job).message], test);
        const first = await (await env.BODIES.get(outboxKey(job.messageId)))?.text();
        const again = makeMessage(job);
        await run([again.message], test);
        expect(again.calls).toEqual(["ack"]);
        expect(await (await env.BODIES.get(outboxKey(job.messageId)))?.text()).toBe(first);
      });

      it("never saves in the outbox, and sends through SES, for any ENV that is not exactly test", async () => {
        for (const ENV of [undefined, "", "Test", "testing", "production", "development"]) {
          await freshLimiter();
          const { job } = await accept();
          saved.push(outboxKey(job.messageId));
          const before = sesCalls.length;
          await run([makeMessage(job).message], makeEnv([], ENV === undefined ? {} : { ENV }));
          expect(sesCalls.length - before, String(ENV)).toBe(1);
          expect(await env.BODIES.get(outboxKey(job.messageId)), String(ENV)).toBeNull();
          expect(await rowOf(job.messageId), String(ENV)).toMatchObject({
            status: "sent",
            sesMessageId: "ses-example-message",
          });
        }
      });

      it("still throws on a missing SES setting when ENV is not test", async () => {
        const { job } = await accept();
        const { message, calls } = makeMessage(job);
        await expect(run([message], makeEnv([], { ...NO_SES, ENV: "production" }))).rejects.toThrow(
          "The setting SES_REGION is not set.",
        );
        expect(calls).toEqual([]);
        expect(await rowOf(job.messageId)).toMatchObject({ status: "queued" });
      });
    });
  });
});
