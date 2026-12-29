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

// GET /v1/senders/{id} in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-070). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The sender read must not queue.");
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

describe("GET /v1/senders/{id} in the Worker", () => {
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
  let mine = { id: "", domainId: "", email: "" };
  let other = { id: "", domainId: "", email: "" };
  let theirs = { id: "", domainId: "", email: "" };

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

  async function addSender(accountId: string, at: string) {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `site${++counter}-${tag}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const email = `hello@${domain.name}`;
    const [row] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId: domain.id,
        fromEmail: email,
        fromName: "Example Team",
        createdAt: new Date(at),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return { id: row.id, domainId: domain.id, email };
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Sender Door A" }, { name: "Example Sender Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    mine = await addSender(a, "2026-12-22T09:00:00Z");
    other = await addSender(a, "2026-12-21T09:00:00Z");
    theirs = await addSender(b, "2026-12-23T09:00:00Z");
    readerA = await makeKey(a, ["domains:read"]);
    contactsOnlyA = await makeKey(a, ["contacts:read"]);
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

  it("gives one sender with its domain, address, name and time", async () => {
    const answer = await get(`/v1/senders/${mine.id}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text)).toEqual({
      id: mine.id,
      domainId: mine.domainId,
      fromEmail: mine.email,
      fromName: "Example Team",
      createdAt: "2026-12-22T09:00:00.000Z",
    });
  });

  it("gives the same sender as the list does", async () => {
    const list = json((await get("/v1/senders?limit=100", readerA.secret)).text) as {
      data: { id: string }[];
    };
    const fromList = list.data.find((row) => row.id === other.id);
    const one = json((await get(`/v1/senders/${other.id}`, readerA.secret)).text);
    expect(one).toEqual(fromList);
  });

  it("answers the same 404 for a sender of another account as for one that does not exist", async () => {
    const foreign = await get(`/v1/senders/${theirs.id}`, readerA.secret);
    const missing = await get(`/v1/senders/snd_${"A".repeat(24)}`, readerA.secret);
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect(foreign.text).toContain("sender_not_found");
    expect(foreign.text).not.toContain(theirs.email);
  });

  it("answers 404 for an ID that cannot be one of ours, even for an address", async () => {
    for (const id of ["nonsense", "dom_abcdefghijklmnopqrstuvwx", "hello%40example.com"]) {
      const answer = await get(`/v1/senders/${id}`, readerA.secret);
      expect(answer.status).toBe(404);
      expect(answer.text).toContain("sender_not_found");
    }
  });

  it("answers 403 missing_scope to a key that may not read domains", async () => {
    const answer = await get(`/v1/senders/${mine.id}`, contactsOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
    const path = `/v1/senders/${mine.id}`;
    expect((await get(path)).status).toBe(401);
    expect((await get(path, `sk_${"Z".repeat(43)}`)).status).toBe(401);
    const doomed = await makeKey(a, ["domains:read"]);
    expect((await get(path, doomed.secret)).status).toBe(200);
    await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
    expect((await get(path, doomed.secret)).status).toBe(401);
  });

  // DELETE and PATCH are routes on this path since D-113, so this test uses PUT.
  it("gives the no-such-route answer for another method", async () => {
    const answer = await request(`/v1/senders/${mine.id}`, readerA.secret, "PUT");
    expect(answer.status).toBe(404);
    expect(answer.text).toContain("not_found");
  });
});
