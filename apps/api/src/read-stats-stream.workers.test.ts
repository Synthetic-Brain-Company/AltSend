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

// The stream filter of GET /v1/stats in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres through
// a Hyperdrive binding (D-090). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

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

describe("GET /v1/stats for one stream in the Worker", () => {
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

  // Adds `count` emails in one stream, each with one event. A "bounced" email has a bounce event.
  async function addMail(
    accountId: string,
    stream: "transactional" | "marketing",
    count: number,
    status: "delivered" | "bounced",
  ) {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `${stream}-${tag}-${++counter}.example.com`, status: "verified" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `statsstream-${tag}-${++counter}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    for (let i = 0; i < count; i++) {
      const [message] = await db
        .insert(messages)
        .values({
          accountId,
          domainId: domain.id,
          contactId: contact.id,
          stream,
          fromAddress: `hello@${stream}-${tag}.example.com`,
          subject: "Example",
          status,
        })
        .returning();
      if (!message) throw new Error("Setup failed.");
      await db.execute(
        sql`update messages set created_at = '2026-12-12T09:00:00Z'::timestamptz where id = ${message.id}`,
      );
      await db.insert(emailEvents).values({
        accountId,
        messageId: message.id,
        type: status === "bounced" ? "hard_bounce" : "delivered",
        sourceEventId: `stats-stream-door-${tag}-${message.id}`,
        occurredAt: new Date("2026-12-12T09:01:00Z"),
      });
    }
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Stats Stream Door A" }, { name: "Example Stats Stream Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await addMail(a, "transactional", 2, "delivered");
    await addMail(a, "marketing", 3, "bounced");
    await addMail(b, "marketing", 5, "delivered");
    readerA = await makeKey(a, ["emails:read"]);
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

  type Stats = {
    emails: { total: number; byStatus: Record<string, number> };
    events: { total: number; byType: Record<string, number> };
  };
  const read = async (query: string) =>
    JSON.parse((await get(`/v1/stats${WINDOW}${query}`, readerA.secret)).text) as Stats;

  it("counts only the stream that was asked for", async () => {
    const transactional = await read("&stream=transactional");
    expect(transactional.emails).toMatchObject({
      total: 2,
      byStatus: { delivered: 2, bounced: 0 },
    });
    expect(transactional.events).toMatchObject({
      total: 2,
      byType: { delivered: 2, hard_bounce: 0 },
    });
    const marketing = await read("&stream=marketing");
    expect(marketing.emails).toMatchObject({ total: 3, byStatus: { delivered: 0, bounced: 3 } });
    expect(marketing.events).toMatchObject({ total: 3, byType: { delivered: 0, hard_bounce: 3 } });
  });

  it("counts both streams when no stream is sent", async () => {
    const all = await read("");
    expect(all.emails.total).toBe(5);
    expect(all.events.total).toBe(5);
  });

  it("never counts the mail of another account", async () => {
    const marketing = await read("&stream=marketing");
    // Account B has 5 marketing emails. Account A sees only its own 3.
    expect(marketing.emails.total).toBe(3);
  });

  it.each([
    "&stream=nonsense",
    "&stream=Marketing",
    "&stream=",
    "&stream=marketing&stream=transactional",
  ])("answers 400 invalid_request for %s", async (query) => {
    const answer = await get(`/v1/stats${WINDOW}${query}`, readerA.secret);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain("invalid_request");
  });
});
