import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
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
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/stats in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres through
// a Hyperdrive binding (D-062). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The stats route must not queue.");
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
const WINDOW = "?since=2026-12-10T00:00:00Z&until=2026-12-20T00:00:00Z";

describe("GET /v1/stats in the Worker", () => {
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
  let domainsOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };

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

  async function addMail(accountId: string, domainName: string, count: number) {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: domainName, status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `stats-${tag}-${++counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    for (let i = 0; i < count; i++) {
      const [message] = await db
        .insert(messages)
        .values({
          accountId,
          domainId: domain.id,
          contactId: contact.id,
          stream: "transactional",
          fromAddress: `hello@${domainName}`,
          subject: "Example",
          status: "delivered",
        })
        .returning();
      if (!message) throw new Error("Setup failed.");
      await db.execute(
        sql`update messages set created_at = '2026-12-12T09:00:00Z'::timestamptz where id = ${message.id}`,
      );
      await db.insert(emailEvents).values({
        accountId,
        messageId: message.id,
        type: "delivered",
        sourceEventId: `stats-door-${tag}-${message.id}`,
        occurredAt: new Date("2026-12-12T09:01:00Z"),
      });
    }
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Stats Door A" }, { name: "Example Stats Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await addMail(a, `stats-a-${tag}.example.com`, 2);
    await addMail(b, `stats-b-${tag}.example.com`, 5);
    readerA = await makeKey(a, ["emails:read"]);
    domainsOnlyA = await makeKey(a, ["domains:read"]);
    readerB = await makeKey(b, ["emails:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("counts the emails and the events of the account in the time", async () => {
    const answer = await get(`/v1/stats${WINDOW}`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(answer.text)).toEqual({
      since: "2026-12-10T00:00:00.000Z",
      until: "2026-12-20T00:00:00.000Z",
      emails: {
        total: 2,
        byStatus: { queued: 0, sent: 0, delivered: 2, bounced: 0, complained: 0, failed: 0 },
      },
      events: {
        total: 2,
        byType: {
          delivered: 2,
          hard_bounce: 0,
          soft_bounce: 0,
          complaint: 0,
          reject: 0,
          delivery_delay: 0,
        },
      },
    });
  });

  it("counts only its own account, whatever the other account has", async () => {
    const asB = JSON.parse((await get(`/v1/stats${WINDOW}`, readerB.secret)).text) as {
      emails: { total: number };
    };
    expect(asB.emails.total).toBe(5);
  });

  it("gives zeros for a time with no mail", async () => {
    const answer = await get(
      "/v1/stats?since=2026-01-01T00:00:00Z&until=2026-01-02T00:00:00Z",
      readerA.secret,
    );
    expect(JSON.parse(answer.text)).toMatchObject({
      emails: { total: 0 },
      events: { total: 0 },
    });
  });

  it("answers 403 missing_scope to a key that may not read emails", async () => {
    const answer = await get(`/v1/stats${WINDOW}`, domainsOnlyA.secret);
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("missing_scope");
  });

  it("answers 401 with no key and with a key we do not know", async () => {
    expect((await get(`/v1/stats${WINDOW}`)).status).toBe(401);
    expect((await get(`/v1/stats${WINDOW}`, `sk_${"Z".repeat(43)}`)).status).toBe(401);
  });

  it.each([
    ["", 400, "invalid_request"],
    ["?since=2026-12-10T00:00:00Z", 400, "invalid_request"],
    ["?since=yesterday&until=today", 400, "invalid_request"],
    ["?since=2026-12-20T00:00:00Z&until=2026-12-10T00:00:00Z", 400, "invalid_window"],
    ["?since=2026-12-10T00:00:00Z&until=2026-12-10T00:00:00Z", 400, "invalid_window"],
    ["?since=2025-01-01T00:00:00Z&until=2026-12-10T00:00:00Z", 400, "invalid_window"],
  ])("answers %s with %s %s", async (query, status, code) => {
    const answer = await get(`/v1/stats${query}`, readerA.secret);
    expect(answer.status).toBe(status);
    expect(answer.text).toContain(code);
  });

  it("answers 405 for another method, saying GET is allowed", async () => {
    const answer = await request(`/v1/stats${WINDOW}`, readerA.secret, "POST");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET");
  });
});
