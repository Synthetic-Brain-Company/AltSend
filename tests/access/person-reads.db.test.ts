import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../../apps/api/src/app.ts";
import { errorsOf, ROUTES } from "../../apps/api/src/contract/routes.ts";
import { PERSON_READ_EXCLUDED } from "../../apps/api/src/person-reads.ts";
import { createAuth, personFromRequest } from "../../packages/auth/src/index.ts";
import * as core from "../../packages/core/src/index.ts";
import {
  account,
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  createDb,
  eq,
  inArray,
  members,
  rateLimit,
  session,
  sql,
  user,
} from "../../packages/db/src/index.ts";

// What a signed-in person may read with the cookie (D-141, CLAUDE.md rules 2 and 8). The tests go
// through the real app, the real sign-in, the real core functions and a real Postgres.
//
// 1. A person reads the data of their own account, and of no other account.
// 2. The role gives the read scopes: a marketer does not read the list of keys.
// 3. A key in the header always wins, and a cookie never opens a route that writes.
// 4. A read leaves nothing in the activity log (D-054), and changes nothing.
// 5. The contract table says which routes a person may read, and it agrees with the app.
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

describe("a signed-in person reads with the cookie", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const auth = createAuth({
    db,
    config: { secret: "r".repeat(40), baseUrl: BASE, trustedOrigins: [BASE, APP] },
  });
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 120;
  const ip = () => `203.0.113.${(ipCounter++ % 100) + 120}`;

  const app = createApp({
    maxRequestBytes: 100_000,
    authenticate: (secret: string) => core.authenticateApiKey(db, secret),
    authenticatePerson: async (request: Request) => {
      const found = await personFromRequest(auth, db, request, [BASE, APP]);
      return found.ok
        ? found
        : { ok: false, error: { code: "not_signed_in", message: "Sign in to do this." } };
    },
    getAccount: (caller: core.KeyCaller) => core.getAccountAs(db, caller),
    listKeys: (caller: core.KeyCaller, input: core.ListKeysInput) =>
      core.listKeysAs(db, caller, input),
    listApprovals: (caller: core.KeyCaller, input: core.ListApprovalsInput) =>
      core.listApprovalsAs(db, caller, input),
    createKey: async () => {
      throw new Error("A cookie must not reach a route that writes.");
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
    return { cookie, userId: person?.id ?? "", accountId: member?.accountId ?? "" };
  }

  const read = (path: string, headers: Record<string, string>) => app.request(path, { headers });
  const codeOf = async (response: Response) =>
    ((await response.json()) as { error?: { code?: string } }).error?.code;
  const logCount = async (accountId: string) =>
    (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId)))
      .length;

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
        await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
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

  it("gives each person the account of that person, and no other", async () => {
    const a = await signUp("reader-a");
    const b = await signUp("reader-b");
    const first = await read("/v1/account", { cookie: a.cookie });
    expect(first.status).toBe(200);
    expect(((await first.json()) as { id: string }).id).toBe(a.accountId);
    const second = await read("/v1/account", { cookie: b.cookie });
    expect(((await second.json()) as { id: string }).id).toBe(b.accountId);
    expect(a.accountId).not.toBe(b.accountId);
  });

  it("shows a person the approvals of their own account only", async () => {
    const a = await signUp("approvals-a");
    const b = await signUp("approvals-b");
    const opened = await core.openApproval(db, {
      accountId: b.accountId,
      actor: { type: "system" },
      kind: "broadcast_send",
      subjectType: "broadcast",
      subjectId: `bct_${run}${counter}`.slice(0, 40),
      summary: "Send the example broadcast.",
    });
    if (!opened.ok) throw new Error("Setup failed.");
    const mine = await read("/v1/approvals", { cookie: a.cookie });
    expect(mine.status).toBe(200);
    expect(await mine.text()).not.toContain(opened.approvalId);
    const theirs = await read("/v1/approvals", { cookie: b.cookie });
    expect(await theirs.text()).toContain(opened.approvalId);
  });

  it("lets an owner read the list of keys, and keeps it from a marketer", async () => {
    const owner = await signUp("keys-owner");
    const marketer = await signUp("keys-marketer");
    await db.update(members).set({ role: "marketer" }).where(eq(members.userId, marketer.userId));
    expect((await read("/v1/keys", { cookie: owner.cookie })).status).toBe(200);
    const refused = await read("/v1/keys", { cookie: marketer.cookie });
    expect(refused.status).toBe(403);
    expect(await codeOf(refused)).toBe("missing_scope");
  });

  it("follows a role change at once, because the role is read from the members table", async () => {
    const person = await signUp("keys-change");
    expect((await read("/v1/keys", { cookie: person.cookie })).status).toBe(200);
    await db.update(members).set({ role: "marketer" }).where(eq(members.userId, person.userId));
    expect((await read("/v1/keys", { cookie: person.cookie })).status).toBe(403);
  });

  it("answers 401 not_signed_in for no sign-in, a bad cookie and a signed-out cookie", async () => {
    const person = await signUp("signed-out");
    const out = await auth.handler(
      new Request(`${BASE}/auth/sign-out`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, cookie: person.cookie },
        body: "{}",
      }),
    );
    expect(out.status).toBe(200);
    for (const cookie of ["nonsense", person.cookie]) {
      const response = await read("/v1/account", { cookie });
      expect(response.status).toBe(401);
      expect(await codeOf(response)).toBe("not_signed_in");
    }
    const none = await read("/v1/account", {});
    expect(none.status).toBe(401);
    expect(await codeOf(none)).toBe("invalid_key");
  });

  it("lets a key in the header win over a cookie, and never falls back to the cookie", async () => {
    const person = await signUp("key-wins");
    const other = await signUp("key-owner");
    const made = await core.createApiKey(db, {
      accountId: other.accountId,
      actor: { type: "person", id: other.userId },
      name: "Example key",
      scopes: ["account:read"],
    });
    if (!made.ok) throw new Error("Setup failed.");
    const win = await read("/v1/account", {
      authorization: `Bearer ${made.key.secret}`,
      cookie: person.cookie,
    });
    expect(((await win.json()) as { id: string }).id).toBe(other.accountId);
    const wrong = await read("/v1/account", {
      authorization: `Bearer sk_${"Z".repeat(43)}`,
      cookie: person.cookie,
    });
    expect(wrong.status).toBe(401);
    expect(await codeOf(wrong)).toBe("invalid_key");
  });

  // Changed on purpose (D-146): a cookie may now change things, with the scopes of the role. What
  // stays true is that nothing changes without a real sign-in. The positive cases are in
  // `person-writes.db.test.ts`.
  it("never lets a call with no real sign-in change anything", async () => {
    const person = await signUp("no-write");
    const before = await db.select().from(apiKeys).where(eq(apiKeys.accountId, person.accountId));
    const change = (headers: Record<string, string>) =>
      app.request("/v1/keys", {
        method: "POST",
        headers: { origin: APP, "content-type": "application/json", ...headers },
        body: JSON.stringify({ name: "Example key", scopes: ["account:read"] }),
      });
    const none = await change({});
    expect(none.status).toBe(401);
    expect(await codeOf(none)).toBe("invalid_key");
    const bad = await change({ cookie: "__Secure-auth.session_token=nonsense" });
    expect(bad.status).toBe(401);
    expect(await codeOf(bad)).toBe("not_signed_in");
    const after = await db.select().from(apiKeys).where(eq(apiKeys.accountId, person.accountId));
    expect(after).toHaveLength(before.length);
  });

  it("does not write to the activity log when a person reads", async () => {
    const person = await signUp("log-free");
    const before = await logCount(person.accountId);
    await read("/v1/account", { cookie: person.cookie });
    await read("/v1/approvals", { cookie: person.cookie });
    expect(await logCount(person.accountId)).toBe(before);
  });

  it("does not take the cookie on the limits route, which is for a key", async () => {
    const person = await signUp("limits");
    const response = await read("/v1/account/limits", { cookie: person.cookie });
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe("invalid_key");
  });

  describe("the contract table", () => {
    it("marks every route that a person may read, and only those", () => {
      const marked = ROUTES.filter((route) => route.personRead === true);
      expect(marked.length).toBeGreaterThan(10);
      for (const route of marked) {
        expect(route.method, route.path).toBe("get");
        expect(route.roles, route.path).toBeUndefined();
        expect(PERSON_READ_EXCLUDED, route.path).not.toContain(route.path);
        expect(errorsOf(route), route.path).toContain("not_signed_in");
      }
      const unmarkedReads = ROUTES.filter(
        (route) => route.method === "get" && route.personRead !== true && !route.roles,
      ).map((route) => route.path);
      expect(unmarkedReads.sort()).toEqual([...PERSON_READ_EXCLUDED].sort());
    });

    it("needs a read scope on every route that a person may read", () => {
      for (const route of ROUTES.filter((r) => r.personRead === true)) {
        expect(route.scopes.length, route.path).toBeGreaterThan(0);
        for (const scope of route.scopes) expect(scope, route.path).toMatch(/:read$/);
      }
    });
  });
});
