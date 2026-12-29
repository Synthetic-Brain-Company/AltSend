import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  inArray,
  messages,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The usage route in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-104). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv(extra: Record<string, string> = {}) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The usage route must not queue.");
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

describe("the usage route in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let readerA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let noScopeA = { id: "", secret: "" };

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
  const seed = async (
    accountId: string,
    name: string,
    sends: [string, string, string | null][],
  ) => {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const made = new Map<string, string>();
    for (const [tag, stream, sentAt] of sends) {
      let id = made.get(tag);
      if (id === undefined) {
        const [row] = await db
          .insert(contacts)
          .values({ accountId, email: `${tag}-${run}@example.org` })
          .returning();
        if (!row) throw new Error("Setup failed.");
        id = row.id;
        made.set(tag, id);
      }
      await db.insert(messages).values({
        accountId,
        domainId: domain.id,
        contactId: id,
        stream: stream as "transactional" | "marketing",
        fromAddress: `news@${name}`,
        subject: "Example",
        ...(sentAt === null ? {} : { sentAt: new Date(sentAt), status: "sent" as const }),
      });
    }
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Usage Door A" }, { name: "Example Usage Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    const a = accountIds[0] ?? "";
    const b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["usage:read"]);
    noScopeA = await makeKey(a, ["emails:read", "contacts:read"]);
    readerB = await makeKey(b, ["usage:read"]);
    await seed(a, `usage-a-${run}.example.com`, [
      ["a1", "transactional", "2026-12-03T10:00:00Z"],
      ["a1", "marketing", "2026-12-04T10:00:00Z"],
      ["a2", "marketing", "2026-12-05T10:00:00Z"],
      ["a3", "transactional", "2026-11-30T23:59:59Z"],
      ["a4", "transactional", null],
    ]);
    await seed(b, `usage-b-${run}.example.com`, [
      ["b1", "transactional", "2026-12-03T10:00:00Z"],
      ["b2", "transactional", "2026-12-03T11:00:00Z"],
      ["b3", "marketing", "2026-12-03T12:00:00Z"],
    ]);
  });

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("counts the active contacts of the month for the account of the key", async () => {
    const answer = await request("/v1/usage?month=2026-12", readerA.secret);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(json(answer.text)).toEqual({
      month: "2026-12",
      since: "2026-12-01T00:00:00.000Z",
      until: "2027-01-01T00:00:00.000Z",
      activeContacts: { total: 2, byStream: { transactional: 1, marketing: 2 } },
      emails: { total: 3, byStream: { transactional: 1, marketing: 2 } },
      limit: null,
      remaining: null,
      overLimit: false,
    });
  });

  it("does not mix accounts", async () => {
    const answer = await request("/v1/usage?month=2026-12", readerB.secret);
    expect(json(answer.text)).toMatchObject({
      activeContacts: { total: 3, byStream: { transactional: 2, marketing: 1 } },
      emails: { total: 3 },
    });
  });

  it("shows the limit from the setting, what remains and whether it is over", async () => {
    const under = await request("/v1/usage?month=2026-12", readerA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "5" },
    });
    expect(json(under.text)).toMatchObject({ limit: 5, remaining: 3, overLimit: false });
    const over = await request("/v1/usage?month=2026-12", readerA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "1" },
    });
    expect(json(over.text)).toMatchObject({ limit: 1, remaining: -1, overLimit: true });
  });

  it("answers server_misconfigured for a bad limit, names the setting, and shows no value", async () => {
    const answer = await request("/v1/usage?month=2026-12", readerA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "lots" },
    });
    expect(answer.status).toBe(500);
    expect(json(answer.text)).toMatchObject({ error: { code: "server_misconfigured" } });
    expect(answer.text).toContain("ACTIVE_CONTACTS_LIMIT");
    expect(answer.text).not.toContain("lots");
  });

  it("answers 403 before it reads the setting, for a key that may not read usage", async () => {
    const answer = await request("/v1/usage?month=2026-12", noScopeA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "lots" },
    });
    expect(answer.status).toBe(403);
    expect(json(answer.text)).toMatchObject({ error: { code: "missing_scope" } });
  });

  it("answers the running month when no month is sent", async () => {
    const answer = await request("/v1/usage", readerA.secret);
    expect(answer.status).toBe(200);
    expect(json(answer.text)).toMatchObject({ month: new Date().toISOString().slice(0, 7) });
  });

  it("answers 400 for a month that is not a month, and 401 for a wrong key", async () => {
    const bad = await request("/v1/usage?month=2026-13", readerA.secret);
    expect(bad.status).toBe(400);
    expect(json(bad.text)).toMatchObject({ error: { code: "invalid_month", field: "month" } });
    const none = await request("/v1/usage", "sk_wrong");
    expect(none.status).toBe(401);
  });

  it("answers 405 with Allow for another method", async () => {
    const answer = await request("/v1/usage", readerA.secret, { method: "POST", body: {} });
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET");
  });
});
