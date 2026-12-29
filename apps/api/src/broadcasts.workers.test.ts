import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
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

// The broadcast draft routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-101). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The broadcast routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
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
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

describe("the broadcast routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let a = "";
  let b = "";
  let writerA = { id: "", secret: "" };
  let readerA = { id: "", secret: "" };
  let writerB = { id: "", secret: "" };
  let senderA = "";
  let senderB = "";

  const makeKey = async (
    accountId: string,
    scopes: string[],
    extra: Record<string, unknown> = {},
  ) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
      ...extra,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };
  const makeSender = async (accountId: string, name: string, status: "verified" | "pending") => {
    const [domain] = await db.insert(domains).values({ accountId, name, status }).returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({ accountId, domainId: domain.id, fromEmail: `news@${name}`, fromName: "Example" })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    return sender.id;
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Broadcast Door A" }, { name: "Example Broadcast Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    writerA = await makeKey(a, ["broadcasts:write", "broadcasts:read"]);
    readerA = await makeKey(a, ["broadcasts:read"]);
    writerB = await makeKey(b, ["broadcasts:write", "broadcasts:read"]);
    senderA = await makeSender(a, `door-a-${run}.example.com`, "verified");
    senderB = await makeSender(b, `door-b-${run}.example.com`, "verified");
  });

  afterAll(async () => {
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

  const draft = (sender: string, extra: Record<string, unknown> = {}) => ({
    name: "December news",
    senderId: sender,
    subject: "What is new",
    bodyText: "Hello.",
    ...extra,
  });
  const make = async (extra: Record<string, unknown> = {}) => {
    const answer = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: draft(senderA, extra),
    });
    expect(answer.status).toBe(201);
    return json(answer.text);
  };

  it("makes a draft, reads it back with its words, and lists it without them", async () => {
    const made = await make({ bodyHtml: "<p>Hi</p>" });
    expect(made).toMatchObject({
      name: "December news",
      senderId: senderA,
      subject: "What is new",
      bodyText: "Hello.",
      bodyHtml: "<p>Hi</p>",
      status: "draft",
      revision: 1,
      created: true,
    });
    expect(String(made.id)).toMatch(/^bct_[0-9A-Za-z]{24}$/);

    const read = await request(`/v1/broadcasts/${made.id}`, readerA.secret);
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(json(read.text)).toMatchObject({
      id: made.id,
      bodyText: "Hello.",
      bodyHtml: "<p>Hi</p>",
    });

    const list = await request("/v1/broadcasts?limit=100", readerA.secret);
    expect(list.status).toBe(200);
    const page = json(list.text) as { data: Record<string, unknown>[]; nextCursor: string | null };
    const entry = page.data.find((item) => item.id === made.id);
    expect(entry).toBeDefined();
    expect(entry).not.toHaveProperty("bodyText");
    expect(entry).not.toHaveProperty("bodyHtml");
  });

  it("gives the first draft again for the same Idempotency-Key", async () => {
    const headers = { "idempotency-key": `door-${run}` };
    const first = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: draft(senderA),
      headers,
    });
    const again = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: draft(senderA, { subject: "Other" }),
      headers,
    });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(json(again.text)).toMatchObject({
      id: json(first.text).id,
      subject: "What is new",
      created: false,
    });
  });

  it("changes a draft with PATCH and a new revision, and discards it with DELETE", async () => {
    const made = await make();
    const patched = await request(`/v1/broadcasts/${made.id}`, writerA.secret, {
      method: "PATCH",
      body: { subject: "New subject" },
    });
    expect(patched.status).toBe(200);
    expect(json(patched.text)).toMatchObject({
      subject: "New subject",
      revision: 2,
      changed: true,
    });
    const same = await request(`/v1/broadcasts/${made.id}`, writerA.secret, {
      method: "PATCH",
      body: { subject: "New subject" },
    });
    expect(json(same.text)).toMatchObject({ revision: 2, changed: false });

    const gone = await request(`/v1/broadcasts/${made.id}`, writerA.secret, { method: "DELETE" });
    expect(gone.status).toBe(200);
    expect(json(gone.text)).toMatchObject({ status: "discarded", changed: true });
    const edit = await request(`/v1/broadcasts/${made.id}`, writerA.secret, {
      method: "PATCH",
      body: { subject: "Too late" },
    });
    expect(edit.status).toBe(409);
    expect(json(edit.text)).toMatchObject({ error: { code: "broadcast_not_draft" } });
    const filtered = await request("/v1/broadcasts?status=discarded&limit=100", readerA.secret);
    const page = json(filtered.text) as { data: { id: string }[] };
    expect(page.data.some((item) => item.id === made.id)).toBe(true);
  });

  it("asks for approval of one revision, answers 202, and changes nothing else", async () => {
    await db.insert(contacts).values([
      { accountId: a, email: `one-${run}@example.org`, subscriptionStatus: "subscribed" },
      { accountId: a, email: `two-${run}@example.org`, subscriptionStatus: "subscribed" },
    ]);
    const made = await make({ name: "Asked" });
    const asked = await request(`/v1/broadcasts/${made.id}/request-send`, writerA.secret, {
      method: "POST",
    });
    expect(asked.status).toBe(202);
    expect(json(asked.text)).toMatchObject({
      id: made.id,
      revision: 1,
      status: "draft",
      recipients: 2,
      approval: { status: "pending" },
    });
    const again = await request(`/v1/broadcasts/${made.id}/request-send`, writerA.secret, {
      method: "POST",
    });
    expect(json(again.text)).toMatchObject({
      approval: { id: (json(asked.text).approval as { id: string }).id },
    });

    // The request is visible to a key that can read approvals, as a request for this revision.
    const [row] = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, `${made.id}.r1`));
    expect(row).toMatchObject({ kind: "broadcast_send", status: "pending", usedAt: null });

    // An edit makes a new revision, so the next request is a new one.
    await request(`/v1/broadcasts/${made.id}`, writerA.secret, {
      method: "PATCH",
      body: { bodyText: "Other." },
    });
    const next = await request(`/v1/broadcasts/${made.id}/request-send`, writerA.secret, {
      method: "POST",
    });
    expect(json(next.text)).toMatchObject({ revision: 2, approval: { status: "pending" } });
    expect((json(next.text).approval as { id: string }).id).not.toBe(
      (json(asked.text).approval as { id: string }).id,
    );
  });

  it("refuses a request when the domain is not verified", async () => {
    const pendingSender = await makeSender(a, `door-pending-${run}.example.com`, "pending");
    const made = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: draft(pendingSender),
    });
    const id = String(json(made.text).id);
    const asked = await request(`/v1/broadcasts/${id}/request-send`, writerA.secret, {
      method: "POST",
    });
    expect(asked.status).toBe(403);
    expect(json(asked.text)).toMatchObject({
      error: { code: "sender_domain_not_verified", field: "senderId" },
    });
  });

  it("does not ask a person when the key is blocked", async () => {
    const blocked = await makeKey(a, ["broadcasts:write"], { approvalMode: "blocked" });
    const made = await make({ name: "Blocked" });
    const asked = await request(`/v1/broadcasts/${made.id}/request-send`, blocked.secret, {
      method: "POST",
    });
    expect(asked.status).toBe(409);
    expect(json(asked.text)).toMatchObject({ error: { code: "approval_required" } });
    const rows = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, `${made.id}.r1`));
    expect(rows).toEqual([]);
  });

  it("answers 404 for another account's draft, and a sender of another account is not found", async () => {
    const made = await make({ name: "Mine" });
    for (const [path, method, body] of [
      [`/v1/broadcasts/${made.id}`, "GET", undefined],
      [`/v1/broadcasts/${made.id}`, "PATCH", { name: "Taken" }],
      [`/v1/broadcasts/${made.id}`, "DELETE", undefined],
      [`/v1/broadcasts/${made.id}/request-send`, "POST", undefined],
    ] as const) {
      const answer = await request(path, writerB.secret, { method, ...(body ? { body } : {}) });
      expect(answer.status).toBe(404);
      expect(json(answer.text)).toMatchObject({
        error: { code: "broadcast_not_found", field: "id" },
      });
    }
    const stolen = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: draft(senderB),
    });
    expect(stolen.status).toBe(404);
    expect(json(stolen.text)).toMatchObject({
      error: { code: "sender_not_found", field: "senderId" },
    });
    const theirs = await request("/v1/broadcasts?limit=100", writerB.secret);
    expect(
      (json(theirs.text) as { data: { id: string }[] }).data.some((item) => item.id === made.id),
    ).toBe(false);
    expect(json((await request(`/v1/broadcasts/${made.id}`, writerA.secret)).text)).toMatchObject({
      name: "Mine",
      status: "draft",
    });
  });

  it("answers 403 missing_scope for a key that may only read, and 400 for bad words", async () => {
    for (const [path, method, body] of [
      ["/v1/broadcasts", "POST", draft(senderA)],
      [`/v1/broadcasts/${writerA.id}`, "PATCH", { name: "x" }],
      [`/v1/broadcasts/${writerA.id}`, "DELETE", undefined],
      [`/v1/broadcasts/${writerA.id}/request-send`, "POST", undefined],
    ] as const) {
      const answer = await request(path, readerA.secret, { method, ...(body ? { body } : {}) });
      expect(answer.status).toBe(403);
      expect(json(answer.text)).toMatchObject({ error: { code: "missing_scope" } });
    }
    const writeOnly = await makeKey(a, ["broadcasts:write"]);
    expect((await request("/v1/broadcasts", writeOnly.secret)).status).toBe(403);
    const bad = await request("/v1/broadcasts", writerA.secret, {
      method: "POST",
      body: draft(senderA, { subject: "Hi\r\nBcc: x" }),
    });
    expect(bad.status).toBe(400);
    expect(json(bad.text)).toMatchObject({
      error: { code: "invalid_broadcast", field: "subject" },
    });
  });

  it("stops a key at its daily limit, and keeps reads open", async () => {
    const limited = await makeKey(a, ["broadcasts:write", "broadcasts:read"], {
      dailyWriteLimit: 1,
    });
    const first = await request("/v1/broadcasts", limited.secret, {
      method: "POST",
      body: draft(senderA),
    });
    expect(first.status).toBe(201);
    const second = await request("/v1/broadcasts", limited.secret, {
      method: "POST",
      body: draft(senderA),
    });
    expect(second.status).toBe(429);
    expect(json(second.text)).toMatchObject({ error: { code: "key_limit_reached" } });
    expect((await request("/v1/broadcasts", limited.secret)).status).toBe(200);
  });

  it("answers 405 for a method that /v1/broadcasts does not take", async () => {
    const answer = await request("/v1/broadcasts", writerA.secret, { method: "PUT" });
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET, POST");
  });
});
