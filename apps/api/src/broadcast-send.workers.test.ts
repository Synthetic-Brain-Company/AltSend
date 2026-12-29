import { env } from "cloudflare:workers";
import { createApiKey, decideApprovalAs } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The send route in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-105). The marketing queue is a fake that keeps what it gets.
// Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

type Batch = { body: { accountId: string; messageId: string } }[];

function makeEnv(queue: { batches: Batch[]; fail: boolean }) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("A broadcast must not use the transactional queue.");
      },
      sendBatch: async () => {
        throw new Error("A broadcast must not use the transactional queue.");
      },
    },
    MARKETING_QUEUE: {
      sendBatch: async (batch: Batch) => {
        if (queue.fail) throw new Error("queue down");
        queue.batches.push(batch);
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  queue: { batches: Batch[]; fail: boolean },
  init: { method?: string; body?: unknown } = {},
) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: init.method ?? "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    makeEnv(queue),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

describe("the send route in the Worker", () => {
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
  let senderId = "";
  let sendKey = { secret: "" };
  let writeKey = { secret: "" };
  let otherSendKey = { secret: "" };
  let counter = 0;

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
  const people = async (id: string, howMany: number) => {
    const rows = Array.from({ length: howMany }, () => ({
      accountId: id,
      email: `w${++counter}-${run}@example.org`,
      subscriptionStatus: "subscribed" as const,
    }));
    for (let start = 0; start < rows.length; start += 1000) {
      await db.insert(contacts).values(rows.slice(start, start + 1000));
    }
  };
  const freshQueue = () => ({ batches: [] as Batch[], fail: false });
  // A draft that a person approved, made through the real routes.
  const approvedDraft = async () => {
    const draft = await request("/v1/broadcasts", writeKey.secret, freshQueue(), {
      body: { name: "December news", senderId, subject: "News", bodyText: "Hello." },
    });
    const id = String(json(draft.text).id);
    const asked = await request(`/v1/broadcasts/${id}/request-send`, writeKey.secret, freshQueue());
    const approvalId = String((json(asked.text).approval as { id: string }).id);
    const decided = await decideApprovalAs(
      db,
      { kind: "person", accountId, userId: "usr_exampleuser", role: "owner" },
      { approvalId, decision: "approve" },
    );
    if (!decided.ok) throw new Error("Setup failed.");
    return { id, approvalId };
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Send Door A" }, { name: "Example Send Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    accountId = accountIds[0] ?? "";
    otherAccountId = accountIds[1] ?? "";
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `send-door-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    senderId = sender.id;
    sendKey = await makeKey(accountId, ["broadcasts:send"]);
    writeKey = await makeKey(accountId, ["broadcasts:write", "broadcasts:read"]);
    otherSendKey = await makeKey(otherAccountId, ["broadcasts:send"]);
  });

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("refuses a send that no person approved, and saves nothing", async () => {
    await people(accountId, 1);
    const draft = await request("/v1/broadcasts", writeKey.secret, freshQueue(), {
      body: { name: "No approval", senderId, subject: "News", bodyText: "Hello." },
    });
    const id = String(json(draft.text).id);
    const queue = freshQueue();
    const answer = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, queue);
    expect(answer.status).toBe(409);
    expect(json(answer.text)).toMatchObject({ error: { code: "approval_required" } });
    expect(queue.batches).toEqual([]);
    expect(await db.select().from(messages).where(eq(messages.broadcastId, id))).toEqual([]);
  });

  it("sends an approved draft: saves the emails, queues them in batches of at most 100", async () => {
    await people(accountId, 249);
    const { id } = await approvedDraft();
    const queue = freshQueue();
    const answer = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, queue);
    expect(answer.status).toBe(202);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = json(answer.text);
    expect(body).toMatchObject({ id, revision: 1, status: "sending", queued: true });
    const recipients = Number(body.recipients);
    expect(recipients).toBeGreaterThanOrEqual(250);

    const saved = await db.select().from(messages).where(eq(messages.broadcastId, id));
    expect(saved).toHaveLength(recipients);
    expect(saved.every((m) => m.stream === "marketing" && m.status === "queued")).toBe(true);
    expect(queue.batches.every((b) => b.length >= 1 && b.length <= 100)).toBe(true);
    expect(queue.batches.length).toBe(Math.ceil(recipients / 100));
    const jobs = queue.batches.flat().map((m) => m.body);
    expect(jobs.every((job) => job.accountId === accountId)).toBe(true);
    expect(jobs.map((job) => job.messageId).sort()).toEqual(saved.map((m) => m.id).sort());
    // The queue job carries IDs only: no address, no subject, no text.
    expect(JSON.stringify(jobs)).not.toMatch(/@|News|Hello/);

    const row = (await db.select().from(broadcasts).where(eq(broadcasts.id, id)))[0];
    expect(row?.status).toBe("sending");
  });

  it("answers 202 with queued false when the queue is down, and the emails stay saved", async () => {
    await people(accountId, 2);
    const { id } = await approvedDraft();
    const queue = freshQueue();
    queue.fail = true;
    const answer = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, queue);
    expect(answer.status).toBe(202);
    expect(json(answer.text)).toMatchObject({ status: "sending", queued: false });
    expect(
      (await db.select().from(messages).where(eq(messages.broadcastId, id))).length,
    ).toBeGreaterThan(0);
    // The approval is used. A second try cannot send again.
    const again = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, freshQueue());
    expect(again.status).toBe(409);
    expect(json(again.text)).toMatchObject({ error: { code: "broadcast_not_draft" } });
  });

  it("answers 403 for a key without broadcasts:send, and 404 for another account's broadcast", async () => {
    const { id, approvalId } = await approvedDraft();
    const noScope = await request(`/v1/broadcasts/${id}/send`, writeKey.secret, freshQueue());
    expect(noScope.status).toBe(403);
    expect(json(noScope.text)).toMatchObject({ error: { code: "missing_scope" } });
    const queue = freshQueue();
    const other = await request(`/v1/broadcasts/${id}/send`, otherSendKey.secret, queue);
    expect(other.status).toBe(404);
    expect(json(other.text)).toMatchObject({ error: { code: "broadcast_not_found" } });
    expect(queue.batches).toEqual([]);
    const approval = (
      await db.select().from(approvalRequests).where(eq(approvalRequests.id, approvalId))
    )[0];
    expect(approval?.usedAt).toBeNull();
  });

  it("answers 401 for a wrong key and 404 for an ID that is not a broadcast ID", async () => {
    expect((await request("/v1/broadcasts/bct_x/send", "sk_wrong", freshQueue())).status).toBe(401);
    const bad = await request("/v1/broadcasts/bct_short/send", sendKey.secret, freshQueue());
    expect(bad.status).toBe(404);
  });
});
