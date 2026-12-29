import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  createDb,
  domains,
  eq,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/senders in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-065). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The sender list must not queue.");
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

describe("GET /v1/senders in the Worker", () => {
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
  let contactsOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let domainOne = "";
  let domainTwo = "";
  let first = { id: "", email: "" };
  let second = { id: "", email: "" };
  let third = { id: "", email: "" };
  let theirs = { id: "", email: "" };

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

  async function addDomain(accountId: string, name: string) {
    const [row] = await db
      .insert(domains)
      .values({ accountId, name, status: "verified" })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  async function addSender(accountId: string, domainId: string, domainName: string, at: string) {
    const email = `hello-${tag}-${++counter}@${domainName}`;
    const [row] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId,
        fromEmail: email,
        fromName: "Example Team",
        createdAt: new Date(at),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return { id: row.id, email };
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Senders Door A" }, { name: "Example Senders Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    domainOne = await addDomain(a, `one-${tag}.example.com`);
    domainTwo = await addDomain(a, `two-${tag}.example.com`);
    const domainB = await addDomain(b, `theirs-${tag}.example.com`);
    first = await addSender(a, domainOne, `one-${tag}.example.com`, "2026-12-20T09:00:00Z");
    second = await addSender(a, domainTwo, `two-${tag}.example.com`, "2026-12-21T09:00:00Z");
    third = {
      ...(await addSender(a, domainOne, `one-${tag}.example.com`, "2026-12-22T09:00:00Z")),
    };
    theirs = await addSender(b, domainB, `theirs-${tag}.example.com`, "2026-12-23T09:00:00Z");
    readerA = await makeKey(a, ["domains:read"]);
    contactsOnlyA = await makeKey(a, ["contacts:read"]);
    readerB = await makeKey(b, ["domains:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("walks the senders page by page with the cursor from the page before, newest first", async () => {
    const page1 = await get("/v1/senders?limit=2", readerA.secret);
    expect(page1.status).toBe(200);
    expect(page1.headers.get("cache-control")).toBe("no-store");
    const body1 = json(page1.text) as { data: { id: string }[]; nextCursor: string };
    expect(body1.data.map((row) => row.id)).toEqual([third.id, second.id]);
    expect(body1.data[1]).toEqual({
      id: second.id,
      domainId: domainTwo,
      fromEmail: second.email,
      fromName: "Example Team",
      createdAt: "2026-12-21T09:00:00.000Z",
    });
    const page2 = await get(
      `/v1/senders?limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`,
      readerA.secret,
    );
    const body2 = json(page2.text) as { data: { id: string }[]; nextCursor: null };
    expect(body2.data.map((row) => row.id)).toEqual([first.id]);
    expect(body2.nextCursor).toBeNull();
  });

  it("filters by domain", async () => {
    const body = json((await get(`/v1/senders?domainId=${domainOne}`, readerA.secret)).text) as {
      data: { id: string }[];
    };
    expect(body.data.map((row) => row.id)).toEqual([third.id, first.id]);
  });

  it("never gives a sender of another account", async () => {
    const mine = await get("/v1/senders?limit=100", readerA.secret);
    expect(mine.text).not.toContain(theirs.id);
    expect(mine.text).not.toContain(theirs.email);
    const asB = json((await get("/v1/senders", readerB.secret)).text) as {
      data: { id: string }[];
    };
    expect(asB.data.map((row) => row.id)).toEqual([theirs.id]);
  });

  it("gives an empty page for a domain of another account, as for one that does not exist", async () => {
    const asB = json((await get("/v1/senders", readerB.secret)).text) as {
      data: { domainId: string }[];
    };
    const foreignDomain = asB.data[0]?.domainId ?? "";
    const other = await get(`/v1/senders?domainId=${foreignDomain}`, readerA.secret);
    const missing = await get("/v1/senders?domainId=dom_doesnotexist000000000000", readerA.secret);
    expect(other.status).toBe(200);
    expect(other.text).toBe(missing.text);
    expect(json(other.text)).toEqual({ data: [], nextCursor: null });
  });

  it("answers 403 missing_scope to a key that may not read domains", async () => {
    const answer = await get("/v1/senders", contactsOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    expect((await get("/v1/senders")).status).toBe(401);
    expect((await get("/v1/senders", `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["domains:read"]);
    expect((await get("/v1/senders", doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get("/v1/senders", doomed.secret)).status).toBe(401);
  });

  it.each([
    ["?limit=0", 400, "invalid_limit"],
    ["?limit=101", 400, "invalid_limit"],
    ["?limit=abc", 400, "invalid_request"],
    ["?cursor=notacursor", 400, "invalid_cursor"],
    ["?domainId=nope", 400, "invalid_request"],
    ["?page=2", 400, "invalid_request"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/senders${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, saying GET and POST are allowed", async () => {
    const answer = await request("/v1/senders", readerA.secret, "PUT");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET, POST");
  });
});
