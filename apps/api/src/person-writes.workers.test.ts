import { env } from "cloudflare:workers";
import {
  account,
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  contacts,
  createDb,
  eq,
  inArray,
  lists,
  members,
  rateLimit,
  session,
  sql,
  user,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// A signed-in person changes things with the cookie, in the real Cloudflare runtime (D-146): the
// Worker, the sign-in library, core and a real Postgres through a Hyperdrive binding. Needs a
// migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const APP = "https://app.example.test";
const BASE = "https://api.example.test";
const SETTINGS = {
  BETTER_AUTH_SECRET: "p".repeat(40),
  AUTH_BASE_URL: BASE,
  AUTH_TRUSTED_ORIGINS: APP,
};
const PASSWORD = "correct horse battery";

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("These routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
    ...SETTINGS,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  const response = await worker.fetch(
    new Request(`${BASE}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(body === undefined
          ? {}
          : { "content-type": "application/json", "content-length": String(body.length) }),
        ...init.headers,
      },
      ...(body === undefined ? {} : { body }),
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;
const cookieOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");

describe("a signed-in person changes things in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 0;
  const ip = () => `198.18.0.${(ipCounter++ % 250) + 1}`;

  const signUp = async (label: string) => {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await call("/auth/sign-up/email", {
      method: "POST",
      body: { name: `Example ${label}`, email, password: PASSWORD },
      headers: { origin: BASE, "cf-connecting-ip": ip() },
    });
    expect(response.status, response.text).toBe(200);
    const [person] = await db.select().from(user).where(eq(user.email, email));
    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.userId, person?.id ?? ""));
    return {
      cookie: cookieOf(response.headers),
      userId: person?.id ?? "",
      accountId: member?.accountId ?? "",
    };
  };

  beforeAll(async () => {
    // The addresses 198.18.0.x are for tests. Only this file uses them.
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.18.0.%'`);
  });

  afterAll(async () => {
    const rows =
      emails.length === 0 ? [] : await db.select().from(user).where(inArray(user.email, emails));
    const userIds = rows.map((row) => row.id);
    if (userIds.length > 0) {
      const memberRows = await db.select().from(members).where(inArray(members.userId, userIds));
      const accountIds = memberRows.map((row) => row.accountId);
      await db.delete(members).where(inArray(members.userId, userIds));
      if (accountIds.length > 0) {
        await db
          .delete(activityLogEntries)
          .where(inArray(activityLogEntries.accountId, accountIds));
        await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
        await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
        await db.delete(lists).where(inArray(lists.accountId, accountIds));
        await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.18.0.%'`);
    await close();
  });

  it("makes a list with the cookie, names the person in the log, and needs a trusted Origin", async () => {
    const person = await signUp("list");
    const refused = await call("/v1/lists", {
      method: "POST",
      body: { name: `Example ${run}` },
      headers: { cookie: person.cookie },
    });
    expect(refused.status, refused.text).toBe(403);
    expect(json(refused.text).error).toMatchObject({ code: "invalid_origin" });
    expect(await db.select().from(lists).where(eq(lists.accountId, person.accountId))).toEqual([]);

    const made = await call("/v1/lists", {
      method: "POST",
      body: { name: `Example ${run}` },
      headers: { cookie: person.cookie, origin: APP },
    });
    expect(made.status, made.text).toBe(201);
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, person.accountId));
    const byList = entries.filter((entry) => entry.action.startsWith("list."));
    expect(byList.length).toBeGreaterThan(0);
    for (const entry of byList) {
      expect(entry.actorType).toBe("person");
      expect(entry.actorId).toBe(person.userId);
    }
  });

  it("gives an owner a new key, and a marketer no key, and follows a change of role", async () => {
    const person = await signUp("keys");
    const body = { name: "Example key", scopes: ["lists:read"] };
    const headers = { cookie: person.cookie, origin: APP };
    const first = await call("/v1/keys", { method: "POST", body, headers });
    expect(first.status, first.text).toBe(201);
    expect(String(json(first.text).secret)).toMatch(/^sk_/);
    await db.update(members).set({ role: "marketer" }).where(eq(members.userId, person.userId));
    const second = await call("/v1/keys", { method: "POST", body, headers });
    expect(second.status, second.text).toBe(403);
    expect(json(second.text).error).toMatchObject({ code: "missing_scope" });
    expect(
      await db.select().from(apiKeys).where(eq(apiKeys.accountId, person.accountId)),
    ).toHaveLength(1);
  });

  it("holds a contact delete for a person to decide, and names the person who asked", async () => {
    const person = await signUp("gate");
    const headers = { cookie: person.cookie, origin: APP };
    const saved = await call("/v1/contacts", {
      method: "POST",
      body: { email: `gate-${run}@example.org` },
      headers,
    });
    expect(saved.status, saved.text).toBeLessThan(300);
    const id = String(json(saved.text).id);
    const removed = await call(`/v1/contacts/${id}`, { method: "DELETE", headers });
    expect(removed.status, removed.text).toBe(202);
    expect(await db.select().from(contacts).where(eq(contacts.id, id))).toHaveLength(1);
    const [request] = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.accountId, person.accountId));
    expect(request?.status).toBe("pending");
    expect(request?.requestedByType).toBe("person");
    expect(request?.requestedById).toBe(person.userId);
  });
});
