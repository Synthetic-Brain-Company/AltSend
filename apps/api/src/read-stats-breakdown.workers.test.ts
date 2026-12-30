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

// The interval and groupBy options of GET /v1/stats in the real Cloudflare runtime: the Worker, Hono, core and a real Postgres
// through a Hyperdrive binding (D-121). Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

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

describe("GET /v1/stats by day and by stream in the Worker", () => {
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
  let senderA = { id: "", secret: "" };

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

  // One email on one day, with one event the same minute.
  async function addMail(
    accountId: string,
    stream: "transactional" | "marketing",
    day: string,
    domainId: string,
    contactId: string,
  ) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId,
        stream,
        fromAddress: `hello@${stream}-${tag}.example.com`,
        subject: "Example",
        status: "delivered",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    await db.execute(
      sql`update messages set created_at = ${`${day}T09:00:00Z`}::timestamptz where id = ${message.id}`,
    );
    await db.insert(emailEvents).values({
      accountId,
      messageId: message.id,
      type: "delivered",
      sourceEventId: `stats-breakdown-door-${tag}-${message.id}`,
      occurredAt: new Date(`${day}T09:01:00Z`),
    });
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([
        { name: "Example Stats Breakdown Door A" },
        { name: "Example Stats Breakdown Door B" },
      ])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    for (const accountId of [a, b]) {
      const [domain] = await db
        .insert(domains)
        .values({
          accountId,
          name: `breakdown-${tag}-${++counter}.example.com`,
          status: "verified",
        })
        .returning();
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: `breakdown-${tag}-${++counter}@example.org` })
        .returning();
      if (!domain || !contact) throw new Error("Setup failed.");
      if (accountId === a) {
        await addMail(a, "transactional", "2026-12-12", domain.id, contact.id);
        await addMail(a, "transactional", "2026-12-12", domain.id, contact.id);
        await addMail(a, "marketing", "2026-12-14", domain.id, contact.id);
      } else {
        await addMail(b, "marketing", "2026-12-12", domain.id, contact.id);
        await addMail(b, "marketing", "2026-12-14", domain.id, contact.id);
      }
    }
    readerA = await makeKey(a, ["emails:read"]);
    senderA = await makeKey(a, ["emails:send"]);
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

  type Counts = {
    emails: { total: number; byStatus: Record<string, number> };
    events: { total: number; byType: Record<string, number> };
  };
  type Stats = Counts & {
    days?: ({ day: string } & Counts)[];
    byStream?: Record<string, Counts>;
  };
  const read = async (query: string) =>
    JSON.parse((await get(`/v1/stats${WINDOW}${query}`, readerA.secret)).text) as Stats;

  it("gives one entry for each day of the time, with the mail of this account only", async () => {
    const stats = await read("&interval=day");
    const days = stats.days ?? [];
    expect(days).toHaveLength(10);
    expect(days.map((day) => day.day)[0]).toBe("2026-12-10");
    expect(days.map((day) => day.day)[9]).toBe("2026-12-19");
    const totals = Object.fromEntries(days.map((day) => [day.day, day.emails.total]));
    expect(totals).toMatchObject({
      "2026-12-11": 0,
      "2026-12-12": 2,
      "2026-12-13": 0,
      "2026-12-14": 1,
    });
    expect(days.reduce((sum, day) => sum + day.emails.total, 0)).toBe(stats.emails.total);
    expect(days.reduce((sum, day) => sum + day.events.total, 0)).toBe(stats.events.total);
    expect(stats.emails.total).toBe(3);
  });

  it("counts each stream on its own, and never the mail of another account", async () => {
    const stats = await read("&groupBy=stream");
    expect(stats.byStream?.transactional?.emails.total).toBe(2);
    expect(stats.byStream?.transactional?.events.total).toBe(2);
    expect(stats.byStream?.marketing?.emails.total).toBe(1);
    expect(stats.byStream?.marketing?.events.total).toBe(1);
  });

  it("gives both together, and keeps the old shape when neither is asked", async () => {
    const both = await read("&interval=day&groupBy=stream&stream=marketing");
    expect(both.days).toHaveLength(10);
    expect(both.byStream?.transactional?.emails.total).toBe(0);
    expect(both.byStream?.marketing?.emails.total).toBe(1);
    const plain = await read("");
    expect(Object.keys(plain).sort()).toEqual(["emails", "events", "since", "until"]);
  });

  it("refuses a key without emails:read, and a value that we do not know", async () => {
    const refused = await get(`/v1/stats${WINDOW}&interval=day`, senderA.secret);
    expect(refused.status).toBe(403);
    for (const query of ["&interval=hour", "&groupBy=domain"]) {
      const answer = await get(`/v1/stats${WINDOW}${query}`, readerA.secret);
      expect(answer.status).toBe(400);
      expect(answer.text).toContain("invalid_request");
    }
  });
});
