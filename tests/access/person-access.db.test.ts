import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../../apps/api/src/app.ts";
import { type ContractRoute, ROUTES } from "../../apps/api/src/contract/routes.ts";
import { createAuth, personFromRequest } from "../../packages/auth/src/index.ts";
import * as core from "../../packages/core/src/index.ts";
import {
  account,
  accounts,
  activityLogEntries,
  apiKeys,
  createDb,
  eq,
  inArray,
  members,
  rateLimit,
  session,
  sql,
  user,
} from "../../packages/db/src/index.ts";

// Who may do what on the routes for a signed-in person (D-139, CLAUDE.md rule 2). The tests go
// through the real app, the real sign-in and a real Postgres.
//
// 1. A call with no cookie, a bad cookie or a key gets 401 not_signed_in. A key never opens one.
// 2. A call that changes something, from a web address that is not trusted, gets 403.
// 3. A person gets the answer for their own account, whatever the other people do.
// 4. Every role in the table gets in, and the role is read at once from the members table.
//
// Needs a migrated database: set DATABASE_URL (see `pnpm test:db`).
// biome-ignore lint/suspicious/noUndeclaredEnvVars: the test database address, as in the other db tests.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const BASE = "https://api.example.test";
const APP = "https://app.example.test";
const PASSWORD = "correct horse battery";
const PERSON_ROUTES = ROUTES.filter((route) => route.roles !== undefined);
const name = (route: ContractRoute) => `${route.method.toUpperCase()} ${route.path}`;

describe("who may do what, on every route for a person", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const auth = createAuth({
    db,
    config: { secret: "p".repeat(40), baseUrl: BASE, trustedOrigins: [BASE, APP] },
  });
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 40;
  const ip = () => `203.0.113.${(ipCounter++ % 250) + 1}`;

  // The app with the real sign-in behind the person check.
  const app = createApp({
    maxRequestBytes: 100_000,
    authenticate: (secret: string) => core.authenticateApiKey(db, secret),
    authenticatePerson: async (request: Request) => {
      const found = await personFromRequest(auth, db, request, [BASE, APP]);
      if (found.ok) return found;
      return found.reason === "invalid_origin"
        ? { ok: false, error: { code: "invalid_origin", message: "From the dashboard only." } }
        : { ok: false, error: { code: "not_signed_in", message: "Sign in to do this." } };
    },
  } as unknown as AppDeps);

  async function signUp(label: string) {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await auth.handler(
      new Request(`${BASE}/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip() },
        body: JSON.stringify({ name: `Example ${label}`, email, password: PASSWORD }),
      }),
    );
    expect(response.status).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const [person] = await db.select().from(user).where(eq(user.email, email));
    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.userId, person?.id ?? ""));
    return { email, cookie, userId: person?.id ?? "", accountId: member?.accountId ?? "" };
  }

  const send = (route: ContractRoute, headers: Record<string, string>, body: unknown = undefined) =>
    app.request(route.path, {
      method: route.method.toUpperCase(),
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const codeOf = async (response: Response) =>
    ((await response.json()) as { error?: { code?: string } }).error?.code;

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '203.0.113.%'`);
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
        await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '203.0.113.%'`);
    await close();
  });

  it("has at least one route for a person", () => {
    expect(PERSON_ROUTES.length).toBeGreaterThan(0);
  });

  describe.each(PERSON_ROUTES.map((route) => [name(route), route] as const))(
    "%s",
    (_name, route) => {
      const unsafe = route.method !== "get";
      const body = unsafe ? {} : undefined;
      // A call that changes something must carry a trusted `Origin`.
      const origin = unsafe ? { origin: APP } : {};

      it("answers 401 not_signed_in with no cookie, a bad cookie, and the cookie of a signed-out person", async () => {
        const gone = await signUp("gone");
        await auth.handler(
          new Request(`${BASE}/auth/sign-out`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: BASE,
              cookie: gone.cookie,
              "cf-connecting-ip": ip(),
            },
            body: "{}",
          }),
        );
        for (const cookie of [undefined, "__Secure-auth.session_token=nonsense", gone.cookie]) {
          const response = await send(route, { ...origin, ...(cookie ? { cookie } : {}) }, body);
          expect(response.status, String(cookie)).toBe(401);
          expect(await codeOf(response)).toBe("not_signed_in");
        }
      });

      it("answers 401 not_signed_in to an API key, even one with every scope", async () => {
        const made = await signUp("keyholder");
        const key = await core.createApiKey(db, {
          accountId: made.accountId,
          actor: { type: "system" },
          name: "Example key",
          scopes: [...core.API_KEY_SCOPES],
        });
        if (!key.ok) throw new Error("Setup failed.");
        const response = await send(
          route,
          { ...origin, authorization: `Bearer ${key.key.secret}` },
          body,
        );
        expect(response.status).toBe(401);
        expect(await codeOf(response)).toBe("not_signed_in");
      });

      it("lets every listed role in", async () => {
        for (const role of route.roles ?? []) {
          const made = await signUp(`role-${role}`);
          await db.update(members).set({ role }).where(eq(members.userId, made.userId));
          const response = await send(route, { ...origin, cookie: made.cookie }, body);
          expect(response.status, role).toBeLessThan(400);
        }
      });

      it("gives each person the answer for their own account only", async () => {
        const a = await signUp("alice");
        const b = await signUp("bob");
        const ra = await send(route, { ...origin, cookie: a.cookie }, body);
        const rb = await send(route, { ...origin, cookie: b.cookie }, body);
        const ta = await ra.text();
        const tb = await rb.text();
        expect(ta).toContain(a.accountId);
        expect(ta).not.toContain(b.accountId);
        expect(ta).not.toContain(b.userId);
        expect(tb).toContain(b.accountId);
        expect(tb).not.toContain(a.accountId);
        expect(tb).not.toContain(a.userId);
      });

      it("sends no body of a person to a call with a cookie from a web address that is not trusted", async () => {
        if (!unsafe) return;
        const made = await signUp("origin");
        for (const bad of [undefined, "https://evil.example.test", "null"]) {
          const response = await send(
            route,
            { cookie: made.cookie, ...(bad ? { origin: bad } : {}) },
            body,
          );
          expect(response.status, String(bad)).toBe(403);
          expect(await codeOf(response)).toBe("invalid_origin");
        }
      });

      it("changes nothing in the log of the person on a refused call", async () => {
        const made = await signUp("quiet");
        const count = async () =>
          (
            await db
              .select()
              .from(activityLogEntries)
              .where(eq(activityLogEntries.accountId, made.accountId))
          ).length;
        const before = await count();
        await send(route, { ...origin }, body);
        await send(route, { cookie: "nonsense", ...origin }, body);
        expect(await count()).toBe(before);
      });
    },
  );

  it("never lets a person read the account of another person through a changed role or cookie", async () => {
    const a = await signUp("owner-a");
    const b = await signUp("owner-b");
    await db.update(members).set({ role: "marketer" }).where(eq(members.userId, b.userId));
    const route = PERSON_ROUTES[0];
    if (!route) throw new Error("A person route is missing.");
    const response = await send(route, { cookie: `${a.cookie}; ${b.cookie}` });
    // Two cookies of the same name: whichever one is read, it is one person and one account.
    const text = await response.text();
    const sawA = text.includes(a.accountId);
    const sawB = text.includes(b.accountId);
    expect(sawA !== sawB || response.status === 401).toBe(true);
  });
});
