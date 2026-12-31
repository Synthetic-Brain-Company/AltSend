import { env } from "cloudflare:workers";
import {
  account,
  accounts,
  activityLogEntries,
  createDb,
  eq,
  inArray,
  members,
  rateLimit,
  session,
  sql,
  user,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// Sign-in in the real Cloudflare runtime (D-139): the Worker, the sign-in library with its password
// hash and its cookies, and a real Postgres through a Hyperdrive binding. Needs a migrated Postgres:
// set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const APP = "https://app.example.test";
const BASE = "https://api.example.test";
const SETTINGS = {
  BETTER_AUTH_SECRET: "w".repeat(40),
  AUTH_BASE_URL: BASE,
  AUTH_TRUSTED_ORIGINS: APP,
};
const PASSWORD = "correct horse battery";

function makeEnv(extra: Record<string, string> = SETTINGS) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("Sign-in must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
    ...extra,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(
  path: string,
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
    makeEnv(init.settings),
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

describe("sign-in in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 100;
  const ip = () => `192.0.2.${(ipCounter++ % 250) + 1}`;

  const signUp = async (label: string) => {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await call("/auth/sign-up/email", {
      method: "POST",
      body: { name: `Example ${label}`, email, password: PASSWORD },
      headers: { origin: BASE, "cf-connecting-ip": ip() },
    });
    return { email, response, cookie: cookieOf(response.headers) };
  };

  beforeAll(async () => {
    // The addresses 192.0.2.x are for documents and tests. Only this file uses them.
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '192.0.2.%'`);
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
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '192.0.2.%'`);
    await close();
  });

  it("signs up, and then GET /v1/me tells who is signed in", async () => {
    const { email, response, cookie } = await signUp("me");
    expect(response.status, response.text).toBe(200);
    expect(cookie).not.toBe("");
    const me = await call("/v1/me", { headers: { cookie } });
    expect(me.status, me.text).toBe(200);
    const [person] = await db.select().from(user).where(eq(user.email, email));
    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.userId, person?.id ?? ""));
    expect(json(me.text)).toEqual({
      userId: person?.id,
      accountId: member?.accountId,
      role: "owner",
      name: "Example me",
      email,
    });
    expect(me.headers.get("cache-control")).toBe("no-store");
  });

  it("signs in again with the password, and a wrong password gives 401 in our error shape", async () => {
    const { email } = await signUp("again");
    const ok = await call("/auth/sign-in/email", {
      method: "POST",
      body: { email, password: PASSWORD },
      headers: { origin: BASE, "cf-connecting-ip": ip() },
    });
    expect(ok.status, ok.text).toBe(200);
    expect(cookieOf(ok.headers)).not.toBe("");
    const wrong = await call("/auth/sign-in/email", {
      method: "POST",
      body: { email, password: "not the right password" },
      headers: { origin: BASE, "cf-connecting-ip": ip() },
    });
    expect(wrong.status).toBe(401);
    expect(json(wrong.text).error).toMatchObject({ code: "invalid_credentials" });
    expect(cookieOf(wrong.headers)).toBe("");
  });

  it("refuses GET /v1/me with no cookie, with a bad cookie, and with an API key", async () => {
    for (const headers of [
      {},
      { cookie: "__Secure-auth.session_token=nonsense" },
      { authorization: `Bearer sk_${"A".repeat(43)}` },
    ]) {
      const me = await call("/v1/me", { headers });
      expect(me.status, JSON.stringify(headers)).toBe(401);
      expect(json(me.text).error).toMatchObject({ code: "not_signed_in" });
    }
  });

  it("ends the sign-in when the person signs out", async () => {
    const { cookie } = await signUp("out");
    const out = await call("/auth/sign-out", {
      method: "POST",
      body: {},
      headers: { cookie, origin: BASE, "cf-connecting-ip": ip() },
    });
    expect(out.status, out.text).toBe(200);
    const me = await call("/v1/me", { headers: { cookie } });
    expect(me.status).toBe(401);
  });

  it("refuses a sign-up from a web address that is not trusted", async () => {
    const response = await call("/auth/sign-up/email", {
      method: "POST",
      body: { name: "Example", email: `evil-${run}@example.org`, password: PASSWORD },
      headers: { origin: "https://evil.example.test", "cf-connecting-ip": ip() },
    });
    emails.push(`evil-${run}@example.org`);
    expect(response.status).toBe(403);
    expect(json(response.text).error).toMatchObject({ code: "invalid_origin" });
    const found = await db
      .select()
      .from(user)
      .where(eq(user.email, `evil-${run}@example.org`));
    expect(found).toHaveLength(0);
  });

  it("answers 404 for a route of the library that is not one of the four", async () => {
    const response = await call("/auth/list-sessions");
    expect(response.status).toBe(404);
    expect(json(response.text).error).toMatchObject({ code: "not_found" });
  });

  it("answers 500 server_misconfigured, naming no value, when a setting is bad", async () => {
    const response = await call("/auth/get-session", {
      settings: { ...SETTINGS, BETTER_AUTH_SECRET: "too-short-secret" },
    });
    expect(response.status).toBe(500);
    expect(json(response.text).error).toMatchObject({ code: "server_misconfigured" });
    expect(response.text).not.toContain("too-short-secret");
    const me = await call("/v1/me", { settings: {} });
    expect(me.status).toBe(500);
    expect(json(me.text).error).toMatchObject({ code: "server_misconfigured" });
  });

  it("does not make /v1 depend on the sign-in settings: a key route works without them", async () => {
    // A call with no key never reaches sign-in, so it gives invalid_key and not server_misconfigured.
    const response = await call("/v1/account", { settings: {} });
    expect(response.status).toBe(401);
    expect(json(response.text).error).toMatchObject({ code: "invalid_key" });
  });
});
