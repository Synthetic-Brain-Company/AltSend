import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
  senderIdentities,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// POST /v1/emails/batch in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-119). The transactional queue is a fake that keeps what it gets.
// Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

type Job = { accountId: string; messageId: string };

function makeEnv(queue: { jobs: Job[]; fail: boolean }) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async (job: Job) => {
        if (queue.fail) throw new Error("queue down");
        queue.jobs.push(job);
      },
      sendBatch: async () => {
        throw new Error("A batch of emails sends each email on its own.");
      },
    },
    MARKETING_QUEUE: {
      send: async () => {
        throw new Error("A transactional email must not use the marketing queue.");
      },
      sendBatch: async () => {
        throw new Error("A transactional email must not use the marketing queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function post(
  secret: string,
  queue: { jobs: Job[]; fail: boolean },
  body: unknown,
  headers: Record<string, string> = {},
  method = "POST",
) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request("https://api.example.test/v1/emails/batch", {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...headers,
      },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    }),
    makeEnv(queue),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

type Answer = {
  results: {
    index: number;
    id?: string;
    status?: string;
    duplicate?: boolean;
    error?: { code: string };
  }[];
  queued: number;
  failed: number;
};

describe("POST /v1/emails/batch in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let accountId = "";
  let otherAccountId = "";
  let from = "";
  let sendKey = { secret: "" };
  let readKey = { secret: "" };
  let otherKey = { secret: "" };
  let counter = 0;
  const fresh = () => ({ jobs: [] as Job[], fail: false });
  const person = () => `batch${++counter}-${run}@example.org`;
  const item = (to = person()) => ({ from, to, subject: "Your receipt", text: "Thank you." });

  const makeKey = async (id: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId: id,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { secret: result.key.secret };
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Batch A" }, { name: "Example Batch B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    accountId = accountIds[0] ?? "";
    otherAccountId = accountIds[1] ?? "";
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `batch-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    from = `hello@${domain.name}`;
    sendKey = await makeKey(accountId, ["emails:send"]);
    readKey = await makeKey(accountId, ["emails:read"]);
    otherKey = await makeKey(otherAccountId, ["emails:send"]);
  });

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("saves and queues every email, in the account of the key, as transactional mail", async () => {
    const queue = fresh();
    const answer = await post(sendKey.secret, queue, { emails: [item(), item(), item()] });
    expect(answer.status).toBe(202);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = JSON.parse(answer.text) as Answer;
    expect(body.queued).toBe(3);
    expect(body.failed).toBe(0);
    expect(body.results.map((result) => result.index)).toEqual([0, 1, 2]);
    const ids = body.results.map((result) => String(result.id));
    expect(queue.jobs.map((job) => job.messageId)).toEqual(ids);
    expect(queue.jobs.every((job) => job.accountId === accountId)).toBe(true);
    const rows = await db.select().from(messages).where(inArray(messages.id, ids));
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.accountId === accountId && row.stream === "transactional")).toBe(
      true,
    );
  });

  it("answers a suppressed address with an error, and still sends the others (never held)", async () => {
    const blocked = person();
    await db.insert(suppressions).values({
      accountId,
      email: blocked,
      reason: "manual",
      scope: "all",
    });
    const queue = fresh();
    const answer = await post(sendKey.secret, queue, {
      emails: [item(), item(blocked), item()],
    });
    expect(answer.status).toBe(202);
    const body = JSON.parse(answer.text) as Answer;
    expect(body.queued).toBe(2);
    expect(body.failed).toBe(1);
    expect(body.results[1]).toMatchObject({ index: 1, error: { code: "recipient_suppressed" } });
    expect(body.results[0]?.status).toBe("queued");
    expect(body.results[2]?.status).toBe("queued");
    expect(queue.jobs).toHaveLength(2);
    // The answer does not repeat the address.
    expect(answer.text).not.toContain(blocked);
  });

  it("answers a sender that is not ours with an error for that email only", async () => {
    const queue = fresh();
    const answer = await post(sendKey.secret, queue, {
      emails: [item(), { ...item(), from: "someone@gmail.com" }],
    });
    expect(answer.status).toBe(202);
    const body = JSON.parse(answer.text) as Answer;
    expect(body.queued).toBe(1);
    expect(body.results[1]?.error?.code).toBe("sender_domain_not_allowed");
  });

  it("saves nothing when one email has a bad field", async () => {
    const before = await db.select().from(messages).where(eq(messages.accountId, accountId));
    const queue = fresh();
    const answer = await post(sendKey.secret, queue, {
      emails: [item(), item(), { ...item(), subject: 7 }],
    });
    expect(answer.status).toBe(400);
    expect(JSON.parse(answer.text)).toMatchObject({
      error: { code: "invalid_request", field: "emails.2.subject" },
    });
    expect(queue.jobs).toEqual([]);
    const after = await db.select().from(messages).where(eq(messages.accountId, accountId));
    expect(after.length).toBe(before.length);
  });

  it("is safe to repeat with the same Idempotency-Key: the same emails, saved once", async () => {
    const emails = [item(), item()];
    const headers = { "idempotency-key": `order-${run}` };
    const first = JSON.parse(
      (await post(sendKey.secret, fresh(), { emails }, headers)).text,
    ) as Answer;
    const before = await db.select().from(messages).where(eq(messages.accountId, accountId));
    const queue = fresh();
    const again = JSON.parse(
      (await post(sendKey.secret, queue, { emails }, headers)).text,
    ) as Answer;
    expect(again.results.map((result) => result.id)).toEqual(
      first.results.map((result) => result.id),
    );
    expect(again.results.every((result) => result.duplicate === true)).toBe(true);
    const after = await db.select().from(messages).where(eq(messages.accountId, accountId));
    expect(after.length).toBe(before.length);
    // The repeat queues the emails again on purpose, as one email does. The queue job is safe to run twice.
    expect(queue.jobs).toHaveLength(2);
  });

  it("keeps the ID of an email that was saved but could not be queued", async () => {
    const queue = { jobs: [] as Job[], fail: true };
    const answer = await post(sendKey.secret, queue, { emails: [item()] });
    expect(answer.status).toBe(202);
    const body = JSON.parse(answer.text) as Answer;
    expect(body.queued).toBe(0);
    expect(body.failed).toBe(1);
    expect(body.results[0]?.error?.code).toBe("queue_unavailable");
    const id = String(body.results[0]?.id);
    const rows = await db.select().from(messages).where(eq(messages.id, id));
    expect(rows).toHaveLength(1);
    expect(answer.text).not.toContain("queue down");
  });

  it("refuses a key without emails:send, and a key of another account sends in its own account", async () => {
    const refused = await post(readKey.secret, fresh(), { emails: [item()] });
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.text)).toMatchObject({ error: { code: "missing_scope" } });
    // The other account has no verified domain for this sender, so its email is refused.
    const other = await post(otherKey.secret, fresh(), { emails: [item()] });
    expect(other.status).toBe(202);
    const body = JSON.parse(other.text) as Answer;
    expect(body.queued).toBe(0);
    expect(body.results[0]?.error?.code).toMatch(/^sender_domain_/);
    const own = await db.select().from(messages).where(eq(messages.accountId, otherAccountId));
    expect(own).toEqual([]);
  });

  it("answers 405 with Allow: POST for another method", async () => {
    const answer = await post(sendKey.secret, fresh(), undefined, {}, "GET");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("POST");
  });
});
