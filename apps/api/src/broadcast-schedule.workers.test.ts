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
import { afterAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// A send with a time (D-127) in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding. The queue is a fake that fails if anything uses it, so
// these tests also show that arming a draft queues nothing. Needs a migrated Postgres: set
// DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  const refused = async () => {
    throw new Error("This test must not use a queue.");
  };
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
    TRANSACTIONAL_QUEUE: { send: refused, sendBatch: refused },
    MARKETING_QUEUE: { send: refused, sendBatch: refused },
  } as unknown as Parameters<typeof worker.fetch>[1];
}

// The parts of an answer that these tests read.
type Body = {
  id: string;
  scheduledFor: string | null;
  approval: { id: string };
  error?: { code: string };
  [name: string]: unknown;
};

async function call(method: string, path: string, secret: string, body?: unknown) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as Body };
}

describe("a send time in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  const later = () => new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();

  async function setupAccount(
    scopes: string[] = ["broadcasts:write", "broadcasts:read", "broadcasts:send"],
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Timed Door ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `tw${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    await db.insert(contacts).values([
      {
        accountId: account.id,
        email: `a${counter}-${run}@example.org`,
        subscriptionStatus: "subscribed",
      },
      {
        accountId: account.id,
        email: `b${counter}-${run}@example.org`,
        subscriptionStatus: "subscribed",
      },
    ]);
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "system" },
      name: "Example key",
      scopes: scopes as never,
    });
    if (!made.ok) throw new Error("Setup failed.");
    return { accountId: account.id, sender, secret: made.key.secret };
  }

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  async function personApproves(accountId: string, approvalId: string) {
    const decided = await decideApprovalAs(
      db,
      { kind: "person", accountId, userId: "usr_exampleuser", role: "owner" },
      { approvalId, decision: "approve" },
    );
    if (!decided.ok) throw new Error("Setup failed.");
  }

  it("goes from a draft with a time, to a person's approval, to an armed draft that queues nothing", async () => {
    const s = await setupAccount();
    const created = await call("POST", "/v1/broadcasts", s.secret, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new",
      bodyText: "Hello.",
      scheduledFor: later(),
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ scheduleApproved: false, status: "draft", revision: 1 });
    expect(typeof created.body.scheduledFor).toBe("string");
    const id = created.body.id;

    // No approval yet.
    const early = await call("POST", `/v1/broadcasts/${id}/schedule`, s.secret);
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ error: { code: "approval_required" } });

    // A call that sends now is refused, because the person approves a time.
    const now = await call("POST", `/v1/broadcasts/${id}/send`, s.secret);
    expect(now.status).toBe(409);
    expect(now.body).toMatchObject({ error: { code: "broadcast_scheduled" } });

    const asked = await call("POST", `/v1/broadcasts/${id}/request-send`, s.secret);
    expect(asked.status).toBe(202);
    await personApproves(s.accountId, asked.body.approval.id);

    const armed = await call("POST", `/v1/broadcasts/${id}/schedule`, s.secret);
    expect(armed.status).toBe(202);
    expect(armed.body).toEqual({
      id,
      revision: 1,
      scheduledFor: created.body.scheduledFor,
      changed: true,
    });
    const again = await call("POST", `/v1/broadcasts/${id}/schedule`, s.secret);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ changed: false });

    const read = await call("GET", `/v1/broadcasts/${id}`, s.secret);
    expect(read.body).toMatchObject({ status: "draft", scheduleApproved: true });
    expect(await db.select().from(messages).where(eq(messages.broadcastId, id))).toEqual([]);
  });

  it("ends the arming when the draft is edited, and the old approval cannot arm it again", async () => {
    const s = await setupAccount();
    const created = await call("POST", "/v1/broadcasts", s.secret, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new",
      bodyText: "Hello.",
      scheduledFor: later(),
    });
    const id = created.body.id;
    const asked = await call("POST", `/v1/broadcasts/${id}/request-send`, s.secret);
    await personApproves(s.accountId, asked.body.approval.id);
    expect((await call("POST", `/v1/broadcasts/${id}/schedule`, s.secret)).status).toBe(202);

    const edited = await call("PATCH", `/v1/broadcasts/${id}`, s.secret, { subject: "Changed" });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ changed: true, scheduleApproved: false, revision: 2 });
    const refused = await call("POST", `/v1/broadcasts/${id}/schedule`, s.secret);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { code: "approval_required" } });

    const cleared = await call("PATCH", `/v1/broadcasts/${id}`, s.secret, { scheduledFor: null });
    expect(cleared.body).toMatchObject({ scheduledFor: null, revision: 3 });
  });

  it("refuses a time that is not a time, and a time that has passed", async () => {
    const s = await setupAccount();
    for (const scheduledFor of ["tomorrow", "2031-01-01T09:00:00", "2020-01-01T09:00:00Z"]) {
      const result = await call("POST", "/v1/broadcasts", s.secret, {
        name: "December news",
        senderId: s.sender.id,
        subject: "S",
        bodyText: "T",
        scheduledFor,
      });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({
        error: { code: "invalid_broadcast", field: "scheduledFor" },
      });
    }
  });

  it("answers 404 for the broadcast of another account, and 403 for a key without the send scope", async () => {
    const s = await setupAccount();
    const other = await setupAccount();
    const created = await call("POST", "/v1/broadcasts", other.secret, {
      name: "December news",
      senderId: other.sender.id,
      subject: "S",
      bodyText: "T",
      scheduledFor: later(),
    });
    const id = created.body.id;
    const notYours = await call("POST", `/v1/broadcasts/${id}/schedule`, s.secret);
    expect(notYours.status).toBe(404);
    expect(notYours.body).toMatchObject({ error: { code: "broadcast_not_found" } });
    const writer = await setupAccount(["broadcasts:write", "broadcasts:read"]);
    const noScope = await call("POST", `/v1/broadcasts/${id}/schedule`, writer.secret);
    expect(noScope.status).toBe(403);
    expect(noScope.body).toMatchObject({ error: { code: "missing_scope" } });
  });
});
