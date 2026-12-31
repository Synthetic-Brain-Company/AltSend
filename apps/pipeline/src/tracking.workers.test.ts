import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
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
} from "@altsend/db";
import { readClickToken, readOpenToken } from "@altsend/email";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";
import type { Job, JobMessage } from "./queue-handler.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";

// These tests run the marketing queue with open and click tracking (D-136) in the real Cloudflare
// runtime. Only SES is faked. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const QUEUE = "example-marketing-queue";
const SECRET = "example-unsubscribe-secret-0123456789abcdef";
const BASE_URL = "https://links.example.com";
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
  UNSUBSCRIBE_BASE_URL: BASE_URL,
};
const HTML =
  '<html><body><p><a href="https://shop.example.org/offer?a=1&amp;b=2">Shop</a></p></body></html>';

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: { send: async () => {} },
    MARKETING_QUEUE: { send: async () => {} },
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
  worker.queue(
    { messages, queue: QUEUE } as unknown as Parameters<typeof worker.queue>[0],
    environment,
  );

describe("marketing mail with tracking", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const suffix = Math.random().toString(36).slice(2, 10);
  let account = "";
  let domainId = "";
  let broadcastId = "";
  let counter = 0;
  const realFetch = globalThis.fetch;
  const sesCalls: { payload: unknown }[] = [];

  const resetLimiter = () =>
    runInDurableObject(env.SEND_LIMITER.getByName(SEND_LIMITER_NAME), async (_object, state) => {
      await state.storage.deleteAll();
    });

  beforeAll(async () => {
    const [row] = await db
      .insert(accounts)
      .values({ name: `Example Tracking Queue ${suffix}` })
      .returning();
    const [domain] = row
      ? await db
          .insert(domains)
          .values({ accountId: row.id, name: `tq-${suffix}.example.com`, status: "verified" })
          .returning()
      : [];
    if (!row || !domain) throw new Error("Setup failed.");
    account = row.id;
    domainId = domain.id;
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account,
        domainId,
        fromEmail: `news@tq-${suffix}.example.com`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId: account,
        name: "Tracking test news",
        senderId: sender.id,
        subject: "News from the tracking test",
        bodyText: "Hello. Shop at https://shop.example.org/offer",
        bodyHtml: HTML,
        status: "sending",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    broadcastId = broadcast.id;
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
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, account));
    await db.delete(messages).where(eq(messages.accountId, account));
    await db.delete(broadcasts).where(eq(broadcasts.accountId, account));
    await db.delete(senderIdentities).where(eq(senderIdentities.accountId, account));
    await db.delete(contacts).where(eq(contacts.accountId, account));
    await db.delete(domains).where(eq(domains.accountId, account));
    await db.delete(accounts).where(eq(accounts.id, account));
    await close();
  });

  async function saved(): Promise<Job> {
    const [contact] = await db
      .insert(contacts)
      .values({
        accountId: account,
        email: `tq${++counter}-${suffix}@example.org`,
        subscriptionStatus: "subscribed",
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
        fromAddress: `news@tq-${suffix}.example.com`,
        fromName: "Example News",
        subject: "News from the tracking test",
        broadcastId,
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { accountId: account, messageId: message.id };
  }

  // The HTML part of the email that SES was given last.
  function lastHtml(): string {
    const payload = sesCalls[sesCalls.length - 1]?.payload as {
      Content: { Raw: { Data: string } };
    };
    const mime = atob(payload.Content.Raw.Data);
    const parts = mime.split(/--=_altsend_[A-Za-z0-9_]+(?:--)?\r\n/).slice(1);
    return atob(((parts[1] ?? "").split("\r\n\r\n")[1] ?? "").replace(/\s+/g, ""));
  }

  it("sends the HTML as it was when TRACKING_ENABLED is not set", async () => {
    await resetLimiter();
    const job = await saved();
    const { message, calls } = makeMessage(job);
    await run([message], makeEnv());
    expect(calls).toEqual(["ack"]);
    const html = lastHtml();
    expect(html).toContain('href="https://shop.example.org/offer?a=1&amp;b=2"');
    expect(html).not.toContain("/t/o/");
    expect(html).not.toContain("/t/c/");
  });

  it("sends the HTML as it was when TRACKING_ENABLED is false", async () => {
    await resetLimiter();
    const job = await saved();
    await run([makeMessage(job).message], makeEnv({ TRACKING_ENABLED: "false" }));
    expect(lastHtml()).not.toContain("/t/o/");
  });

  it("adds a signed picture and signed links when TRACKING_ENABLED is true", async () => {
    await resetLimiter();
    const job = await saved();
    const { message, calls } = makeMessage(job);
    await run([message], makeEnv({ TRACKING_ENABLED: "true" }));
    expect(calls).toEqual(["ack"]);
    const html = lastHtml();
    const config = { secret: SECRET, previousSecrets: [] };

    const click = /href="https:\/\/links\.example\.com\/t\/c\/([^"]+)"/.exec(html);
    expect(await readClickToken(config, click?.[1] ?? "")).toMatchObject({
      messageId: job.messageId,
      url: "https://shop.example.org/offer?a=1&b=2",
    });
    const open = /src="https:\/\/links\.example\.com\/t\/o\/([^"]+)"/.exec(html);
    expect(await readOpenToken(config, open?.[1] ?? "")).toBe(job.messageId);
    // The unsubscribe link is there as it was made, and it is not wrapped.
    expect(html).toContain(`href="https://links.example.com/unsubscribe/${job.messageId}.`);
    // One link is wrapped (the shop link). The unsubscribe link is not.
    expect(html.match(/\/t\/c\//g)).toHaveLength(1);
  });

  it("does not change the saved broadcast", async () => {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, broadcastId));
    expect(row?.bodyHtml).toBe(HTML);
  });

  it("throws on a bad TRACKING_ENABLED before it reads any message, and says only the name", async () => {
    const job = await saved();
    const { message, calls } = makeMessage(job);
    const before = sesCalls.length;
    await expect(run([message], makeEnv({ TRACKING_ENABLED: "yes" }))).rejects.toThrow(
      /TRACKING_ENABLED/,
    );
    expect(calls).toEqual([]);
    expect(sesCalls.length).toBe(before);
  });
});
