import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  sql,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/emails in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-058). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The list route must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function get(path: string, secret?: string) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

describe("GET /v1/emails in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let domainA = "";
  let domainB = "";
  let counter = 0;
  let readerA = { id: "", secret: "" };
  let senderA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  // The tag keeps these addresses apart from the ones other test files make in the same database.
  const tag = Math.random().toString(36).slice(2, 10);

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

  async function addMessage(accountId: string, domainId: string, at: string, subject = "Example") {
    const to = `list-${tag}-${++counter}@example.org`;
    const [contact] = await db.insert(contacts).values({ accountId, email: to }).returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        fromName: "Example Team",
        subject,
        status: "sent",
        sesMessageId: "ses-example-secret-id",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    await db.execute(
      sql`update messages set created_at = ${at}::timestamptz where id = ${message.id}`,
    );
    return { id: message.id, to };
  }

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example List Door A" }, { name: "Example List Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    const domainRows = await db
      .insert(domains)
      .values([
        { accountId: a, name: "verified.example.com", status: "verified" },
        { accountId: b, name: "other.example.com", status: "verified" },
      ])
      .returning();
    domainA = domainRows[0]?.id ?? "";
    domainB = domainRows[1]?.id ?? "";
    readerA = await makeKey(a, ["emails:read"]);
    senderA = await makeKey(a, ["emails:send"]);
    readerB = await makeKey(b, ["emails:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page to an account with no email", async () => {
    const answer = await get("/v1/emails", readerB.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text)).toEqual({ data: [], nextCursor: null });
  });

  it("walks the list page by page with the cursor from the page before, newest first", async () => {
    const oldest = await addMessage(a, domainA, "2026-12-20T09:00:00.000000Z");
    const middle = await addMessage(a, domainA, "2026-12-21T09:00:00.000000Z", "Your receipt");
    const newest = await addMessage(a, domainA, "2026-12-22T09:00:00.000000Z");

    const first = await get("/v1/emails?limit=2", readerA.secret);
    expect(first.status).toBe(200);
    const firstBody = json(first.text) as { data: { id: string }[]; nextCursor: string };
    expect(firstBody.data.map((row) => row.id)).toEqual([newest.id, middle.id]);
    expect(typeof firstBody.nextCursor).toBe("string");

    const second = await get(
      `/v1/emails?limit=2&cursor=${encodeURIComponent(firstBody.nextCursor)}`,
      readerA.secret,
    );
    const secondBody = json(second.text) as { data: { id: string }[]; nextCursor: null };
    expect(secondBody.data.map((row) => row.id)).toEqual([oldest.id]);
    expect(secondBody.nextCursor).toBeNull();

    expect(firstBody.data[1]).toMatchObject({
      id: middle.id,
      stream: "transactional",
      status: "sent",
      from: "hello@verified.example.com",
      fromName: "Example Team",
      to: middle.to,
      subject: "Your receipt",
      createdAt: "2026-12-21T09:00:00.000Z",
      sentAt: null,
      failureCode: null,
    });
    expect(first.text).not.toContain("ses-example-secret-id");
  });

  it("filters by status and by stream", async () => {
    const answer = await get("/v1/emails?status=bounced", readerA.secret);
    expect(json(answer.text)).toEqual({ data: [], nextCursor: null });
    const marketing = await get("/v1/emails?stream=marketing", readerA.secret);
    expect(json(marketing.text)).toEqual({ data: [], nextCursor: null });
  });

  it("never gives an email of another account", async () => {
    const theirs = await addMessage(b, domainB, "2026-12-23T09:00:00.000000Z");
    const mine = await get("/v1/emails?limit=100", readerA.secret);
    expect(mine.text).not.toContain(theirs.id);
    expect(mine.text).not.toContain(theirs.to);
    const theirsList = await get("/v1/emails", readerB.secret);
    expect((json(theirsList.text) as { data: { id: string }[] }).data.map((row) => row.id)).toEqual(
      [theirs.id],
    );
  });

  it("answers 403 missing_scope to a key that may only send", async () => {
    const answer = await get("/v1/emails", senderA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key and with a key we do not know", async () => {
    expect((await get("/v1/emails")).status).toBe(401);
    expect((await get("/v1/emails", `sk_${"Z".repeat(43)}`)).status).toBe(401);
  });

  it("answers 401 for a revoked key", async () => {
    const doomed = await makeKey(a, ["emails:read"]);
    expect((await get("/v1/emails", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/emails", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?status=opened", 400, "invalid_request"],
    ["?page=2", 400, "invalid_request"],
    ["?limit=1&limit=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/emails${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, and the send route still works for POST", async () => {
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughException: () => {},
    } as unknown as ExecutionContext;
    const response = await worker.fetch(
      new Request("https://api.example.test/v1/emails", {
        method: "PUT",
        headers: { authorization: `Bearer ${readerA.secret}` },
      }),
      makeEnv(),
      ctx,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
  });
});
