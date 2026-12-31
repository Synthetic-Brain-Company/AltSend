import { env } from "cloudflare:workers";
import { createApiKey, decideApprovalAs } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  createDb,
  domains,
  eq,
  inArray,
  segments,
  senderIdentities,
  templates,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The template and segment delete routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-129). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv(extra: Record<string, string> = {}) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The delete routes must not queue.");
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
const RULE = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }] };

describe("the template and segment delete routes in the Worker", () => {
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

  const WRITE = ["templates:write", "segments:write"];

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: `Example Delete Door A ${run}` }, { name: `Example Delete Door B ${run}` }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    writerA = await makeKey(accountIds[0] ?? "", WRITE);
    readerA = await makeKey(accountIds[0] ?? "", ["templates:read", "segments:read"]);
    writerB = await makeKey(accountIds[1] ?? "", WRITE);
  });

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(segments).where(inArray(segments.accountId, accountIds));
      await db.delete(templates).where(inArray(templates.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  const approveAll = async (accountId: string) => {
    const pending = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.accountId, accountId));
    for (const request of pending) {
      if (request.status !== "pending") continue;
      const done = await decideApprovalAs(
        db,
        { kind: "person", accountId, userId: "usr_exampleuser", role: "owner" },
        { approvalId: request.id, decision: "approve" },
      );
      if (!done.ok) throw new Error("Setup failed.");
    }
  };

  it("asks a person first for a template, then deletes it after the yes", async () => {
    const made = await request("/v1/templates", writerA.secret, {
      method: "POST",
      body: { name: `Welcome ${run}`, subject: "Hello", bodyText: "Hello there." },
    });
    expect(made.status).toBe(201);
    const id = String(json(made.text).id);
    const first = await request(`/v1/templates/${id}`, writerA.secret, { method: "DELETE" });
    expect(first.status).toBe(202);
    expect(json(first.text)).toMatchObject({ id, approval: { status: "pending" } });
    expect(await db.select().from(templates).where(eq(templates.id, id))).toHaveLength(1);
    await approveAll(accountIds[0] ?? "");
    const second = await request(`/v1/templates/${id}`, writerA.secret, { method: "DELETE" });
    expect(second.status).toBe(200);
    expect(json(second.text)).toEqual({ id, deleted: true });
    expect(await db.select().from(templates).where(eq(templates.id, id))).toEqual([]);
    const gone = await request(`/v1/templates/${id}`, writerA.secret, { method: "DELETE" });
    expect(gone.status).toBe(404);
  });

  it("asks a person first for a segment, then deletes it after the yes", async () => {
    const made = await request("/v1/segments", writerA.secret, {
      method: "POST",
      body: { name: `Pro ${run}`, rule: RULE },
    });
    expect(made.status).toBe(201);
    const id = String(json(made.text).id);
    const first = await request(`/v1/segments/${id}`, writerA.secret, { method: "DELETE" });
    expect(first.status).toBe(202);
    expect(await db.select().from(segments).where(eq(segments.id, id))).toHaveLength(1);
    await approveAll(accountIds[0] ?? "");
    const second = await request(`/v1/segments/${id}`, writerA.secret, { method: "DELETE" });
    expect(second.status).toBe(200);
    expect(json(second.text)).toEqual({ id, deleted: true });
    expect(await db.select().from(segments).where(eq(segments.id, id))).toEqual([]);
  });

  it("keeps a segment that a broadcast uses, with 409 and no approval", async () => {
    const made = await request("/v1/segments", writerA.secret, {
      method: "POST",
      body: { name: `Used ${run}`, rule: RULE },
    });
    const id = String(json(made.text).id);
    const accountId = accountIds[0] ?? "";
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `del-${run}.example.com`, status: "verified" })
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
    await db.insert(broadcasts).values({
      accountId,
      name: "Example",
      senderId: sender.id,
      subject: "Example",
      bodyText: "Hello.",
      segmentId: id,
      audienceRule: RULE,
    });
    const before = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, id));
    const result = await request(`/v1/segments/${id}`, writerA.secret, { method: "DELETE" });
    expect(result.status).toBe(409);
    expect(json(result.text)).toMatchObject({ error: { code: "segment_in_use", field: "id" } });
    expect(
      await db.select().from(approvalRequests).where(eq(approvalRequests.subjectId, id)),
    ).toHaveLength(before.length);
  });

  it("answers 404, never 403, for a template or a segment of another account", async () => {
    const template = await request("/v1/templates", writerB.secret, {
      method: "POST",
      body: { name: `Theirs ${run}`, subject: "Hello", bodyText: "Hello." },
    });
    const segment = await request("/v1/segments", writerB.secret, {
      method: "POST",
      body: { name: `Theirs ${run}`, rule: RULE },
    });
    const templateId = String(json(template.text).id);
    const segmentId = String(json(segment.text).id);
    const one = await request(`/v1/templates/${templateId}`, writerA.secret, { method: "DELETE" });
    const two = await request(`/v1/segments/${segmentId}`, writerA.secret, { method: "DELETE" });
    expect(one.status).toBe(404);
    expect(two.status).toBe(404);
    expect(
      await db
        .select()
        .from(approvalRequests)
        .where(inArray(approvalRequests.subjectId, [templateId, segmentId])),
    ).toEqual([]);
  });

  it("answers 403 to a key that can only read, and 401 without a key", async () => {
    const id = "tpl_abcdefghijklmnopqrstuvwx";
    const reader = await request(`/v1/templates/${id}`, readerA.secret, { method: "DELETE" });
    expect(reader.status).toBe(403);
    const other = await request(`/v1/segments/seg_abcdefghijklmnopqrstuvwx`, readerA.secret, {
      method: "DELETE",
    });
    expect(other.status).toBe(403);
    const none = await request(`/v1/templates/${id}`, "sk_nope", { method: "DELETE" });
    expect(none.status).toBe(401);
  });
});
