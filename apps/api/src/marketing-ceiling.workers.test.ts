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

// The marketing ceiling on the send route in the real Cloudflare runtime (D-131): the Worker,
// Hono, core and a real Postgres through a Hyperdrive binding. The marketing queue is a fake that keeps what it gets.
// Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

type Batch = { body: { accountId: string; messageId: string } }[];

function makeEnv(settings: Record<string, string>) {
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
    MARKETING_QUEUE: { sendBatch: async (_batch: Batch) => {} },
    MAX_REQUEST_BYTES: "100000",
    ...settings,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  settings: Record<string, string>,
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
    makeEnv(settings),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

describe("the marketing ceiling on the send route, in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let accountId = "";
  let domainId = "";
  let senderId = "";
  let sendKey = { secret: "" };
  let writeKey = { secret: "" };
  let readKey = { secret: "" };
  let counter = 0;

  const makeKey = async (scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { secret: result.key.secret };
  };
  const person = async () => {
    const [row] = await db
      .insert(contacts)
      .values({
        accountId,
        email: `c${++counter}-${run}@example.org`,
        subscriptionStatus: "subscribed",
      })
      .returning({ id: contacts.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  };
  const earlier = async (contactId: string, howMany: number) => {
    await db.insert(messages).values(
      Array.from({ length: howMany }, () => ({
        accountId,
        domainId,
        contactId,
        stream: "marketing" as const,
        fromAddress: "news@example.com",
        subject: "Earlier",
        status: "sent" as const,
      })),
    );
  };
  // A draft that a person approved, made through the real routes.
  const approvedDraft = async () => {
    const draft = await request(
      "/v1/broadcasts",
      writeKey.secret,
      {},
      {
        body: { name: "December news", senderId, subject: "News", bodyText: "Hello." },
      },
    );
    const id = String(json(draft.text).id);
    const asked = await request(`/v1/broadcasts/${id}/request-send`, writeKey.secret, {});
    const approvalId = String((json(asked.text).approval as { id: string }).id);
    const decided = await decideApprovalAs(
      db,
      { kind: "person", accountId, userId: "usr_exampleuser", role: "owner" },
      { approvalId, decision: "approve" },
    );
    if (!decided.ok) throw new Error("Setup failed.");
    return id;
  };

  beforeAll(async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Ceiling Door ${run}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountId = account.id;
    accountIds.push(accountId);
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `ceiling-door-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    domainId = domain.id;
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    senderId = sender.id;
    sendKey = await makeKey(["broadcasts:send"]);
    writeKey = await makeKey(["broadcasts:write", "broadcasts:read"]);
    readKey = await makeKey(["broadcasts:read"]);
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

  it("leaves out a person over the ceiling, and answers how many", async () => {
    const heavy = await person();
    await person();
    await person();
    await earlier(heavy, 1);
    const id = await approvedDraft();
    const answer = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, {
      MARKETING_CEILING_PER_MONTH: "1",
    });
    expect(answer.status).toBe(202);
    expect(json(answer.text)).toMatchObject({ id, recipients: 2, skippedByCeiling: 1 });
    const saved = await db.select().from(messages).where(eq(messages.broadcastId, id));
    expect(saved.map((m) => m.contactId)).not.toContain(heavy);
  });

  it("has no ceiling when the setting is not set, or is empty", async () => {
    for (const settings of [{}, { MARKETING_CEILING_PER_MONTH: "" }]) {
      const id = await approvedDraft();
      const answer = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, settings);
      expect(answer.status).toBe(202);
      expect(json(answer.text)).toMatchObject({ skippedByCeiling: 0 });
      expect(Number(json(answer.text).recipients)).toBeGreaterThanOrEqual(3);
    }
  });

  it("answers server_misconfigured for a bad setting, saves nothing and keeps the approval", async () => {
    const id = await approvedDraft();
    for (const bad of ["0", "thirty", "-1", "2.5"]) {
      const answer = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, {
        MARKETING_CEILING_PER_MONTH: bad,
      });
      expect(answer.status).toBe(500);
      const body = json(answer.text);
      expect(body).toMatchObject({ error: { code: "server_misconfigured" } });
      expect(answer.text).toContain("MARKETING_CEILING_PER_MONTH");
      expect(answer.text).not.toContain(`"${bad}"`);
    }
    expect(await db.select().from(messages).where(eq(messages.broadcastId, id))).toEqual([]);
    // The setting is fixed: the same approval still works.
    const fixed = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, {});
    expect(fixed.status).toBe(202);
  });

  it("checks the scope before the setting: a key that cannot send never sees a bad setting", async () => {
    const id = "bct_000000000000000000000000";
    for (const key of [readKey, writeKey]) {
      const answer = await request(`/v1/broadcasts/${id}/send`, key.secret, {
        MARKETING_CEILING_PER_MONTH: "nope",
      });
      expect(answer.status).toBe(403);
      expect(json(answer.text)).toMatchObject({ error: { code: "missing_scope" } });
    }
  });

  it("answers 409 broadcast_no_recipients, with the reason, when everyone is over the ceiling", async () => {
    const solo = await person();
    await earlier(solo, 100);
    // All the earlier people are over a ceiling of 1 by now: each got an email in the tests above.
    const all = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.accountId, accountId));
    for (const contact of all) {
      const got = await db
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.contactId, contact.id));
      if (got.length === 0) await earlier(contact.id, 1);
    }
    const id = await approvedDraft();
    const answer = await request(`/v1/broadcasts/${id}/send`, sendKey.secret, {
      MARKETING_CEILING_PER_MONTH: "1",
    });
    expect(answer.status).toBe(409);
    expect(json(answer.text)).toMatchObject({ error: { code: "broadcast_no_recipients" } });
    expect(answer.text).toContain("most marketing emails");
  });
});
