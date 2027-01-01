import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createR2BodyStore, sendTransactional } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  senderIdentities,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { readUnsubscribeToken } from "@altsend/email";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";
import type { Job, JobMessage } from "./queue-handler.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";

// These tests run the marketing queue in the real Cloudflare runtime: the Worker, a real Postgres
// through a Hyperdrive binding and the send limiter object. Only SES is faked, because a test must
// never call SES. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const QUEUE = "example-marketing-queue";
const SECRET = "example-unsubscribe-secret-0123456789abcdef";
const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  SES_BLOCK_ERROR_TYPES: "AccountSuspendedException,SendingPausedException",
  MARKETING_QUEUE_NAME: QUEUE,
  UNSUBSCRIBE_SECRET: SECRET,
  UNSUBSCRIBE_BASE_URL: "https://links.example.com",
};

type Requeued = { job: Job; options: { delaySeconds?: number } | undefined };

function makeEnv(
  requeued: Requeued[],
  overrides: Record<string, unknown> = {},
  transactional: Requeued[] = [],
) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: {
      send: async (job: Job, options?: { delaySeconds?: number }) => {
        transactional.push({ job, options });
      },
    },
    MARKETING_QUEUE: {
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

const run = (messages: JobMessage[], environment: ReturnType<typeof makeEnv>, queue = QUEUE) =>
  worker.queue({ messages, queue } as unknown as Parameters<typeof worker.queue>[0], environment);

describe("the marketing queue", () => {
  describe("with a bad setup", () => {
    const job = { accountId: "acc_a", messageId: "msg_a" };

    it.each(["UNSUBSCRIBE_SECRET", "UNSUBSCRIBE_BASE_URL"])(
      "throws when %s is missing, and reads no message",
      async (name) => {
        const { message, calls } = makeMessage(job);
        await expect(run([message], makeEnv([], { [name]: undefined }))).rejects.toThrow(
          `The setting ${name} is not set.`,
        );
        expect(calls).toEqual([]);
      },
    );

    it("throws on a missing SES setting before it reads any message", async () => {
      const { message, calls } = makeMessage(job);
      await expect(run([message], makeEnv([], { SES_REGION: undefined }))).rejects.toThrow(
        "The setting SES_REGION is not set.",
      );
      expect(calls).toEqual([]);
    });

    it("throws on a short secret, and does not show it", async () => {
      const { message, calls } = makeMessage(job);
      const error = await run([message], makeEnv([], { UNSUBSCRIBE_SECRET: "too-short" })).then(
        () => null,
        (e: unknown) => e,
      );
      expect(String(error)).toContain("secret");
      expect(String(error)).not.toContain("too-short");
      expect(calls).toEqual([]);
    });

    it.each(["http://links.example.com", "not a url", "https://links.example.com/?a=1"])(
      "throws on the base address %s, and names the setting",
      async (value) => {
        const { message, calls } = makeMessage(job);
        const error = await run([message], makeEnv([], { UNSUBSCRIBE_BASE_URL: value })).then(
          () => null,
          (e: unknown) => e,
        );
        expect(String(error)).toContain("UNSUBSCRIBE_BASE_URL");
        expect(calls).toEqual([]);
      },
    );

    it.each(["not json", '{"a":1}', "[1,2]"])(
      "throws on the old secrets %s, and names the setting",
      async (value) => {
        const { message, calls } = makeMessage(job);
        await expect(
          run([message], makeEnv([], { UNSUBSCRIBE_PREVIOUS_SECRETS: value })),
        ).rejects.toThrow("UNSUBSCRIBE_PREVIOUS_SECRETS");
        expect(calls).toEqual([]);
      },
    );

    it("throws when the database binding is missing", async () => {
      const { message, calls } = makeMessage(job);
      await expect(run([message], makeEnv([], { HYPERDRIVE: undefined }))).rejects.toThrow(
        "The HYPERDRIVE binding is not set.",
      );
      expect(calls).toEqual([]);
    });

    it("does not need the unsubscribe settings for the transactional queue", async () => {
      // A batch from another queue name is the transactional queue. A missing unsubscribe setting
      // must not stop it. It fails here only on the SES setting, which it does need.
      const { message } = makeMessage(job);
      await expect(
        run(
          [message],
          makeEnv([], {
            UNSUBSCRIBE_SECRET: undefined,
            UNSUBSCRIBE_BASE_URL: undefined,
            SES_REGION: undefined,
          }),
          "altsend-transactional",
        ),
      ).rejects.toThrow("The setting SES_REGION is not set.");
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
    const accountIds: string[] = [];
    const suffix = Math.random().toString(36).slice(2, 10);
    let counter = 0;
    let account = "";
    let domainId = "";
    let senderId = "";
    let broadcastId = "";
    const realFetch = globalThis.fetch;
    const sesCalls: { payload: unknown }[] = [];

    const resetLimiter = () =>
      runInDurableObject(env.SEND_LIMITER.getByName(SEND_LIMITER_NAME), async (_object, state) => {
        await state.storage.deleteAll();
      });

    beforeAll(async () => {
      const [row] = await db
        .insert(accounts)
        .values({ name: `Example Marketing Queue ${suffix}` })
        .returning();
      if (!row) throw new Error("Setup failed.");
      account = row.id;
      accountIds.push(row.id);
      const [domain] = await db
        .insert(domains)
        .values({ accountId: account, name: `mq-${suffix}.example.com`, status: "verified" })
        .returning();
      if (!domain) throw new Error("Setup failed.");
      domainId = domain.id;
      const [sender] = await db
        .insert(senderIdentities)
        .values({
          accountId: account,
          domainId,
          fromEmail: `news@mq-${suffix}.example.com`,
          fromName: "Example News",
        })
        .returning();
      if (!sender) throw new Error("Setup failed.");
      senderId = sender.id;
      const [broadcast] = await db
        .insert(broadcasts)
        .values({
          accountId: account,
          name: "Queue test news",
          senderId,
          subject: "News from the queue test",
          bodyText: "Hello from the marketing queue test.",
          status: "sending",
        })
        .returning();
      if (!broadcast) throw new Error("Setup failed.");
      broadcastId = broadcast.id;
      // SES is faked here. The Worker's call to SES is a plain `fetch`.
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        sesCalls.push({ payload: JSON.parse(await request.text()) });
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
        await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
        await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
        await db.delete(contacts).where(eq(contacts.accountId, id));
        await db.delete(domains).where(eq(domains.accountId, id));
        await db.delete(accounts).where(eq(accounts.id, id));
      }
      await close();
    });

    // One saved email of the broadcast, the way a broadcast send leaves it.
    async function saved(status: "subscribed" | "unsubscribed" = "subscribed") {
      const [contact] = await db
        .insert(contacts)
        .values({
          accountId: account,
          email: `mq${++counter}-${suffix}@example.org`,
          subscriptionStatus: status,
        })
        .returning();
      if (!contact) throw new Error("Setup failed.");
      const [message] = await db
        .insert(messages)
        .values({
          accountId: account,
          domainId,
          contactId: contact.id,
          stream: "marketing",
          fromAddress: `news@mq-${suffix}.example.com`,
          fromName: "Example News",
          subject: "News from the queue test",
          broadcastId,
        })
        .returning();
      if (!message) throw new Error("Setup failed.");
      return { job: { accountId: account, messageId: message.id } satisfies Job, contact };
    }

    const rowOf = async (id: string) => {
      const [row] = await db.select().from(messages).where(eq(messages.id, id));
      if (!row) throw new Error("The message is gone.");
      return row;
    };

    it("sends one marketing email with the unsubscribe headers, and not again for a repeat job", async () => {
      await resetLimiter();
      const { job, contact } = await saved();
      const requeued: Requeued[] = [];
      const first = makeMessage(job);
      const before = sesCalls.length;

      await run([first.message], makeEnv(requeued));

      expect(first.calls).toEqual(["ack"]);
      expect(requeued).toEqual([]);
      const calls = sesCalls.slice(before);
      expect(calls).toHaveLength(1);
      const payload = calls[0]?.payload as {
        ConfigurationSetName: string;
        EmailTags: { Name: string; Value: string }[];
        Content: { Raw: { Data: string } };
      };
      expect(payload.EmailTags).toEqual([{ Name: "message_id", Value: job.messageId }]);
      const mime = atob(payload.Content.Raw.Data);
      expect(mime).toContain(`To: ${contact.email}`);
      expect(mime).toContain("List-Unsubscribe: <https://links.example.com/");
      expect(mime).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
      // The link is signed with our secret, and it reads back as this message and no other.
      const link = /List-Unsubscribe: <https:\/\/links\.example\.com\/unsubscribe\/([^>]+)>/.exec(
        mime,
      );
      expect(link?.[1]).toBeDefined();
      expect(
        await readUnsubscribeToken({ secret: SECRET, previousSecrets: [] }, link?.[1] ?? ""),
      ).toBe(job.messageId);
      expect(mime).toContain("From: Example News <news@");
      const encodedBody = mime.split("\r\n\r\n")[1] ?? "";
      // The words, then the visible footer with the same link as the header (D-120).
      expect(atob(encodedBody.replace(/\s+/g, ""))).toBe(
        `Hello from the marketing queue test.\n\n--\nYou get this email because you agreed to hear from the sender.\nUnsubscribe: https://links.example.com/unsubscribe/${link?.[1]}\n`,
      );
      expect(await rowOf(job.messageId)).toMatchObject({
        status: "sent",
        sesMessageId: "ses-example-message",
      });

      const second = makeMessage(job);
      await run([second.message], makeEnv(requeued));
      expect(second.calls).toEqual(["ack"]);
      expect(sesCalls.length - before).toBe(1);
    });

    it("never puts the secret or an address in what it logs", async () => {
      await resetLimiter();
      const { job, contact } = await saved();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await run([makeMessage(job).message], makeEnv([]));
      const text = JSON.stringify(log.mock.calls);
      log.mockRestore();
      expect(text).toContain("marketing_queue_batch");
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(contact.email);
      expect(text).not.toContain(job.messageId);
    });

    it("holds the marketing jobs past the daily cap, with a delay, on the marketing queue", async () => {
      // The test settings give a daily cap of 2 for marketing. The third email is held.
      await resetLimiter();
      const jobs = [(await saved()).job, (await saved()).job, (await saved()).job];
      const requeued: Requeued[] = [];
      const transactional: Requeued[] = [];
      const items = jobs.map((job) => makeMessage(job));
      const before = sesCalls.length;

      await run(
        items.map((item) => item.message),
        makeEnv(requeued, {}, transactional),
      );

      expect(sesCalls.length - before).toBe(2);
      expect(requeued).toHaveLength(1);
      expect(transactional).toEqual([]);
      for (const item of items) expect(item.calls).toEqual(["ack"]);
      const held = requeued[0];
      expect(held?.options?.delaySeconds).toBeGreaterThan(1);
      const heldRow = await rowOf(held?.job.messageId ?? "");
      expect(heldRow).toMatchObject({ status: "queued", sendingStartedAt: null });
      // The sweep is told that a job is on its way, so it does not add a second one (D-036).
      expect(heldRow.lastQueuedAt).not.toBeNull();
    });

    it("holds a job while the marketing stream is paused, and sends it after the pause is lifted", async () => {
      await resetLimiter();
      const { job } = await saved();
      const [pause] = await db
        .insert(streamPauses)
        .values({ accountId: account, stream: "marketing", reason: "bounce_rate" })
        .returning();
      const requeued: Requeued[] = [];
      const before = sesCalls.length;
      try {
        await run([makeMessage(job).message], makeEnv(requeued));
        expect(sesCalls.length - before).toBe(0);
        expect(requeued).toEqual([{ job, options: { delaySeconds: 60 } }]);
        expect((await rowOf(job.messageId)).status).toBe("queued");
      } finally {
        if (pause) {
          await db
            .update(streamPauses)
            .set({ liftedAt: new Date() })
            .where(eq(streamPauses.id, pause.id));
        }
      }
      await run([makeMessage(job).message], makeEnv([]));
      expect(sesCalls.length - before).toBe(1);
      expect((await rowOf(job.messageId)).status).toBe("sent");
    });

    it("is not held by a transactional pause, and a marketing pause does not hold transactional mail", async () => {
      await resetLimiter();
      const { job } = await saved();
      const [pause] = await db
        .insert(streamPauses)
        .values({ accountId: account, stream: "transactional", reason: "bounce_rate" })
        .returning();
      const before = sesCalls.length;
      try {
        await run([makeMessage(job).message], makeEnv([]));
        expect(sesCalls.length - before).toBe(1);
        expect((await rowOf(job.messageId)).status).toBe("sent");
      } finally {
        if (pause) {
          await db
            .update(streamPauses)
            .set({ liftedAt: new Date() })
            .where(eq(streamPauses.id, pause.id));
        }
      }

      // The other way round: a marketing pause never holds a transactional email.
      await resetLimiter();
      const bodies = createR2BodyStore(env.BODIES);
      const sent = await sendTransactional(
        db,
        {
          accountId: account,
          actor: { type: "system" },
          from: `hello@mq-${suffix}.example.com`,
          to: `tx${++counter}-${suffix}@example.org`,
          subject: "Example subject",
          text: "Hello from the transactional side.",
        },
        { bodies },
      );
      if (!sent.ok) throw new Error("Setup failed.");
      const [marketingPause] = await db
        .insert(streamPauses)
        .values({ accountId: account, stream: "marketing", reason: "bounce_rate" })
        .returning();
      try {
        const calls = makeMessage({ accountId: account, messageId: sent.messageId });
        const mark = sesCalls.length;
        await run([calls.message], makeEnv([]), "altsend-transactional");
        expect(sesCalls.length - mark).toBe(1);
        expect((await rowOf(sent.messageId)).status).toBe("sent");
      } finally {
        if (marketingPause) {
          await db
            .update(streamPauses)
            .set({ liftedAt: new Date() })
            .where(eq(streamPauses.id, marketingPause.id));
        }
      }
    });

    it("fails an email for a person who is no longer subscribed, and sends nothing", async () => {
      await resetLimiter();
      const { job } = await saved("unsubscribed");
      const first = makeMessage(job);
      const before = sesCalls.length;
      await run([first.message], makeEnv([]));
      expect(first.calls).toEqual(["ack"]);
      expect(sesCalls.length - before).toBe(0);
      expect(await rowOf(job.messageId)).toMatchObject({
        status: "failed",
        failureCode: "recipient_not_subscribed",
      });
    });

    it("fails an email for a suppressed address, and sends nothing", async () => {
      await resetLimiter();
      const { job, contact } = await saved();
      await db.insert(suppressions).values({
        accountId: account,
        email: contact.email,
        reason: "unsubscribe",
        scope: "marketing",
      });
      const before = sesCalls.length;
      await run([makeMessage(job).message], makeEnv([]));
      expect(sesCalls.length - before).toBe(0);
      expect((await rowOf(job.messageId)).failureCode).toBe("recipient_suppressed");
    });

    it("saves a marketing email in the test outbox, with the unsubscribe headers, when ENV is test (D-143)", async () => {
      await resetLimiter();
      const { job, contact } = await saved();
      const key = `test-outbox/${job.messageId}.eml`;
      const before = sesCalls.length;
      try {
        const marketing = makeMessage(job);
        await run(
          [marketing.message],
          makeEnv([], {
            ENV: "test",
            SES_REGION: undefined,
            SES_ACCESS_KEY_ID: undefined,
            SES_SECRET_ACCESS_KEY: undefined,
            SES_CONFIGURATION_SET: undefined,
          }),
        );
        expect(marketing.calls).toEqual(["ack"]);
        expect(sesCalls.length).toBe(before);
        expect(await rowOf(job.messageId)).toMatchObject({
          status: "sent",
          sesMessageId: `test-${job.messageId}`,
        });
        const mime = (await (await env.BODIES.get(key))?.text()) ?? "";
        expect(mime).toContain(`To: ${contact.email}`);
        expect(mime).toContain("List-Unsubscribe: <https://links.example.com/");
        expect(mime).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
      } finally {
        await env.BODIES.delete(key);
      }
    });

    it("sends a marketing email through SES, and saves nothing in the outbox, when ENV is not exactly test", async () => {
      for (const ENV of ["Test", "production"]) {
        await resetLimiter();
        const { job } = await saved();
        const before = sesCalls.length;
        await run([makeMessage(job).message], makeEnv([], { ENV }));
        expect(sesCalls.length - before, ENV).toBe(1);
        expect(await env.BODIES.get(`test-outbox/${job.messageId}.eml`), ENV).toBeNull();
      }
    });
  });
});
