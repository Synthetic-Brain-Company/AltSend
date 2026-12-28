import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  consents,
  contacts,
  createDb,
  eq,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/contacts/{id}/consents in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-068). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The activity log read must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(path: string, secret?: string, method = "GET") {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const get = (path: string, secret?: string) => request(path, secret);

describe("GET /v1/contacts/{id}/consents in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  let a = "";
  let b = "";
  let readerA = { id: "", secret: "" };
  let sendOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let contactA = "";
  let emptyContactA = "";
  let contactB = "";
  let first = "";
  let second = "";
  let third = "";
  let theirs = "";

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

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  async function addContact(accountId: string) {
    const [row] = await db
      .insert(contacts)
      .values({ accountId, email: `person-${tag}-${++counter}@example.com` })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  async function addConsent(
    accountId: string,
    contactId: string,
    source: "api" | "form" | "import" | "dashboard",
    note: string | null,
    at: string,
  ) {
    const [row] = await db
      .insert(consents)
      .values({ accountId, contactId, source, note, createdAt: new Date(at) })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Consents Door A" }, { name: "Example Consents Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    contactA = await addContact(a);
    emptyContactA = await addContact(a);
    contactB = await addContact(b);
    first = await addConsent(a, contactA, "api", null, "2026-12-20T09:00:00Z");
    second = await addConsent(a, contactA, "form", "Ticked the box", "2026-12-21T09:00:00Z");
    third = await addConsent(a, contactA, "import", null, "2026-12-22T09:00:00Z");
    theirs = await addConsent(
      b,
      contactB,
      "dashboard",
      "Their secret note",
      "2026-12-23T09:00:00Z",
    );
    readerA = await makeKey(a, ["contacts:read"]);
    sendOnlyA = await makeKey(a, ["emails:send", "emails:read"]);
    readerB = await makeKey(b, ["contacts:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(consents).where(eq(consents.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("lists the records of a contact, newest first, with the fields and nothing else", async () => {
    const answer = await get(`/v1/contacts/${contactA}/consents`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = json(answer.text) as { data: Record<string, unknown>[]; nextCursor: null };
    expect(body.data.map((row) => row.id)).toEqual([third, second, first]);
    expect(body.data[1]).toEqual({
      id: second,
      source: "form",
      note: "Ticked the box",
      createdAt: "2026-12-21T09:00:00.000Z",
    });
    expect(body.data[0]).toMatchObject({ source: "import", note: null });
    expect(body.nextCursor).toBeNull();
  });

  it("walks the records page by page with the cursor from the page before", async () => {
    const page1 = await get(`/v1/contacts/${contactA}/consents?limit=2`, readerA.secret);
    const body1 = json(page1.text) as { data: { id: string }[]; nextCursor: string };
    expect(body1.data.map((row) => row.id)).toEqual([third, second]);
    const page2 = await get(
      `/v1/contacts/${contactA}/consents?limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`,
      readerA.secret,
    );
    const body2 = json(page2.text) as { data: { id: string }[]; nextCursor: null };
    expect(body2.data.map((row) => row.id)).toEqual([first]);
    expect(body2.nextCursor).toBeNull();
  });

  it("gives an empty page for a contact with no record", async () => {
    const answer = await get(`/v1/contacts/${emptyContactA}/consents`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(json(answer.text)).toEqual({ data: [], nextCursor: null });
  });

  it("answers 404 contact_not_found for a contact of another account, the same as for one that does not exist", async () => {
    const foreign = await get(`/v1/contacts/${contactB}/consents`, readerA.secret);
    const missing = await get(`/v1/contacts/ctc_${"A".repeat(24)}/consents`, readerA.secret);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect(foreign.text).toContain("contact_not_found");
    expect(foreign.text).not.toContain(theirs);
    expect(foreign.text).not.toContain("Their secret note");
    const asB = json((await get(`/v1/contacts/${contactB}/consents`, readerB.secret)).text) as {
      data: { id: string }[];
    };
    expect(asB.data.map((row) => row.id)).toEqual([theirs]);
  });

  it("answers 404 for an ID that cannot be a contact, even for an address", async () => {
    for (const id of ["nonsense", "msg_abcdefghijklmnopqrstuvwx", "someone%40example.com"]) {
      const answer = await get(`/v1/contacts/${id}/consents`, readerA.secret);
      expect(answer.status).toBe(404);
      expect(answer.text).toContain("contact_not_found");
    }
  });

  it("answers 403 missing_scope to a key that may not read contacts", async () => {
    const answer = await get(`/v1/contacts/${contactA}/consents`, sendOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    const path = `/v1/contacts/${contactA}/consents`;
    expect((await get(path)).status).toBe(401);
    expect((await get(path, `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["contacts:read"]);
    expect((await get(path, doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get(path, doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?page=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/contacts/${contactA}/consents${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, saying GET is allowed", async () => {
    const answer = await request(`/v1/contacts/${contactA}/consents`, readerA.secret, "POST");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET");
  });
});
