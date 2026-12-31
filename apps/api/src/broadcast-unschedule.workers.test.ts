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
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The pull-back of a send time and the schedule filter in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-130). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv(extra: Record<string, string> = {}) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("These routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
    ...extra,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    settings?: Record<string, string>;
  } = {},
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
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${secret}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    makeEnv(init.settings),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;
const HOUR = 60 * 60 * 1000;

describe("a send time that is pulled back, in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let writerA = { id: "", secret: "" };
  let readerA = { id: "", secret: "" };
  let writerB = { id: "", secret: "" };
  let senderA = "";
  let senderB = "";

  const makeKey = async (accountId: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };

  const makeSender = async (accountId: string, tag: string) => {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `pb-${tag}-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    await db.insert(contacts).values({
      accountId,
      email: `pb-${tag}-${run}@example.org`,
      subscriptionStatus: "subscribed",
    });
    return sender.id;
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: `Example Pullback A ${run}` }, { name: `Example Pullback B ${run}` }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    const a = accountIds[0] ?? "";
    const b = accountIds[1] ?? "";
    writerA = await makeKey(a, ["broadcasts:write", "broadcasts:read", "broadcasts:send"]);
    readerA = await makeKey(a, ["broadcasts:read"]);
    writerB = await makeKey(b, ["broadcasts:write", "broadcasts:read", "broadcasts:send"]);
    senderA = await makeSender(a, "a");
    senderB = await makeSender(b, "b");
  });

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  const makeDraft = async (secret: string, senderId: string, hours: number | null = 2) => {
    const made = await request("/v1/broadcasts", secret, {
      method: "POST",
      body: {
        name: `News ${run}`,
        senderId,
        subject: "News",
        bodyText: "Hello.",
        ...(hours === null
          ? {}
          : { scheduledFor: new Date(Date.now() + hours * HOUR).toISOString() }),
      },
    });
    expect(made.status).toBe(201);
    return String(json(made.text).id);
  };

  const arm = async (secret: string, accountId: string, id: string) => {
    const asked = await request(`/v1/broadcasts/${id}/request-send`, secret, { method: "POST" });
    expect(asked.status).toBe(202);
    const approvalId = String((json(asked.text).approval as { id: string }).id);
    const done = await decideApprovalAs(
      db,
      { kind: "person", accountId, userId: "usr_exampleuser", role: "owner" },
      { approvalId, decision: "approve" },
    );
    if (!done.ok) throw new Error("Setup failed.");
    const armed = await request(`/v1/broadcasts/${id}/schedule`, secret, { method: "POST" });
    expect(armed.status).toBe(202);
  };

  it("pulls an armed draft back, and the list shows it before and after", async () => {
    const accountId = accountIds[0] ?? "";
    const id = await makeDraft(writerA.secret, senderA);
    await arm(writerA.secret, accountId, id);
    const before = await request("/v1/broadcasts?schedule=armed", writerA.secret);
    expect(before.status).toBe(200);
    expect((json(before.text).data as { id: string }[]).map((row) => row.id)).toContain(id);

    const pulled = await request(`/v1/broadcasts/${id}/schedule`, writerA.secret, {
      method: "DELETE",
    });
    expect(pulled.status).toBe(200);
    expect(json(pulled.text)).toMatchObject({
      id,
      status: "draft",
      scheduleApproved: false,
      revision: 2,
      changed: true,
    });
    const after = await request("/v1/broadcasts?schedule=armed", writerA.secret);
    expect((json(after.text).data as { id: string }[]).map((row) => row.id)).not.toContain(id);
    const waiting = await request("/v1/broadcasts?schedule=needs_approval", writerA.secret);
    expect((json(waiting.text).data as { id: string }[]).map((row) => row.id)).toContain(id);

    // Again: nothing is armed now, so nothing changes.
    const again = await request(`/v1/broadcasts/${id}/schedule`, writerA.secret, {
      method: "DELETE",
    });
    expect(again.status).toBe(200);
    expect(json(again.text)).toMatchObject({ revision: 2, changed: false });
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, id));
    expect(row?.scheduleApprovalId).toBeNull();
  });

  it("answers the filter none, and 400 for a value that is not one", async () => {
    const id = await makeDraft(writerA.secret, senderA, null);
    const none = await request("/v1/broadcasts?schedule=none", writerA.secret);
    expect(none.status).toBe(200);
    expect((json(none.text).data as { id: string }[]).map((row) => row.id)).toContain(id);
    const bad = await request("/v1/broadcasts?schedule=soon", writerA.secret);
    expect(bad.status).toBe(400);
  });

  it("answers 404, never 403, for a draft of another account, and keeps it armed", async () => {
    const accountB = accountIds[1] ?? "";
    const theirs = await makeDraft(writerB.secret, senderB);
    await arm(writerB.secret, accountB, theirs);
    const result = await request(`/v1/broadcasts/${theirs}/schedule`, writerA.secret, {
      method: "DELETE",
    });
    expect(result.status).toBe(404);
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, theirs));
    expect(row?.scheduleApprovalId).not.toBeNull();
    const listed = await request("/v1/broadcasts?schedule=armed", writerA.secret);
    expect((json(listed.text).data as { id: string }[]).map((r) => r.id)).not.toContain(theirs);
  });

  it("answers 403 to a key that can only read, and 401 without a key", async () => {
    const id = `bct_${"a".repeat(24)}`;
    const reader = await request(`/v1/broadcasts/${id}/schedule`, readerA.secret, {
      method: "DELETE",
    });
    expect(reader.status).toBe(403);
    const none = await request(`/v1/broadcasts/${id}/schedule`, "sk_nope", { method: "DELETE" });
    expect(none.status).toBe(401);
  });
});
