import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, contacts, createDb, eq, sql } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/contacts and GET /v1/contacts/{id} in the real Cloudflare runtime: the Worker, Hono, core
// and a real Postgres through a Hyperdrive binding (D-059). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The contact reads must not queue.");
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

describe("GET /v1/contacts in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;
  let readerA = { id: "", secret: "" };
  let writerA = { id: "", secret: "" };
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

  async function addContact(
    accountId: string,
    at: string,
    status: "never_subscribed" | "subscribed" | "unsubscribed" = "never_subscribed",
  ) {
    const email = `read-${tag}-${++counter}@example.org`;
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email, subscriptionStatus: status })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    await db.execute(
      sql`update contacts set created_at = ${at}::timestamptz where id = ${contact.id}`,
    );
    return { id: contact.id, email };
  }

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Contacts Door A" }, { name: "Example Contacts Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["contacts:read"]);
    writerA = await makeKey(a, ["contacts:write", "emails:read"]);
    readerB = await makeKey(b, ["contacts:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives an empty page to an account with no contact", async () => {
    const answer = await get("/v1/contacts", readerB.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text)).toEqual({ data: [], nextCursor: null });
  });

  it("walks the list page by page with the cursor from the page before, newest first", async () => {
    const oldest = await addContact(a, "2026-12-20T09:00:00.000000Z");
    const middle = await addContact(a, "2026-12-21T09:00:00.000000Z", "subscribed");
    const newest = await addContact(a, "2026-12-22T09:00:00.000000Z", "unsubscribed");

    const first = await get("/v1/contacts?limit=2", readerA.secret);
    expect(first.status).toBe(200);
    const firstBody = json(first.text) as { data: { id: string }[]; nextCursor: string };
    expect(firstBody.data.map((row) => row.id)).toEqual([newest.id, middle.id]);
    expect(firstBody.data[1]).toEqual({
      id: middle.id,
      email: middle.email,
      subscriptionStatus: "subscribed",
      firstName: null,
      lastName: null,
      attributes: {},
      createdAt: "2026-12-21T09:00:00.000Z",
    });

    const second = await get(
      `/v1/contacts?limit=2&cursor=${encodeURIComponent(firstBody.nextCursor)}`,
      readerA.secret,
    );
    const secondBody = json(second.text) as { data: { id: string }[]; nextCursor: null };
    expect(secondBody.data.map((row) => row.id)).toEqual([oldest.id]);
    expect(secondBody.nextCursor).toBeNull();
  });

  it("filters by subscription status", async () => {
    const answer = await get("/v1/contacts?subscriptionStatus=subscribed", readerA.secret);
    const body = json(answer.text) as { data: { subscriptionStatus: string }[] };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]?.subscriptionStatus).toBe("subscribed");
  });

  it("never gives a contact of another account", async () => {
    const theirs = await addContact(b, "2026-12-23T09:00:00.000000Z");
    const mine = await get("/v1/contacts?limit=100", readerA.secret);
    expect(mine.text).not.toContain(theirs.id);
    expect(mine.text).not.toContain(theirs.email);
    const theirsList = await get("/v1/contacts", readerB.secret);
    expect((json(theirsList.text) as { data: { id: string }[] }).data.map((row) => row.id)).toEqual(
      [theirs.id],
    );
  });

  it("reads one contact by its ID", async () => {
    const contact = await addContact(a, "2026-12-19T09:00:00.000000Z", "subscribed");
    const answer = await get(`/v1/contacts/${contact.id}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(json(answer.text)).toEqual({
      id: contact.id,
      email: contact.email,
      subscriptionStatus: "subscribed",
      firstName: null,
      lastName: null,
      attributes: {},
      createdAt: "2026-12-19T09:00:00.000Z",
    });
  });

  it("gives the same 404 for a contact of another account as for one that does not exist", async () => {
    const theirs = await addContact(b, "2026-12-19T09:00:00.000000Z");
    const real = await get(`/v1/contacts/${theirs.id}`, readerA.secret);
    const missing = await get("/v1/contacts/ctc_doesnotexist000000000000", readerA.secret);
    expect(real.status).toBe(404);
    expect(real.text).toBe(missing.text);
    expect(real.text).toContain("contact_not_found");
    expect(real.text).not.toContain(theirs.email);
  });

  it("answers 403 missing_scope to a key that may not read contacts", async () => {
    expect((await get("/v1/contacts", writerA.secret)).status).toBe(403);
    expect((await get("/v1/contacts/ctc_doesnotexist000000000000", writerA.secret)).status).toBe(
      403,
    );
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/contacts")).status).toBe(401);
    expect((await get("/v1/contacts", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["contacts:read"]);
    expect((await get("/v1/contacts", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/contacts", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?subscriptionStatus=opened", 400, "invalid_request"],
    ["?email=person%40example.org", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/contacts${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("writes nothing to the activity log", async () => {
    await get("/v1/contacts", readerA.secret);
    const rows = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, a));
    expect(rows.filter((row) => row.action.startsWith("contact."))).toEqual([]);
  });
});
