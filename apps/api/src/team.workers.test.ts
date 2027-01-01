import { env } from "cloudflare:workers";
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
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The team routes (D-149), in the real Cloudflare runtime: the Worker, the sign-in library, core
// and a real Postgres through a Hyperdrive binding. This proves that `index.ts` wires the three
// routes to core. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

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

describe("the team routes in the Worker", () => {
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
  const ip = () => `198.18.7.${(ipCounter++ % 250) + 1}`;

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
      memberId: member?.id ?? "",
    };
  };

  // Puts a signed-up person into another account as their only place. There is no invite yet.
  const moveInto = async (person: { userId: string }, accountId: string, role: "admin") => {
    await db.delete(members).where(eq(members.userId, person.userId));
    const [made] = await db
      .insert(members)
      .values({ accountId, userId: person.userId, role })
      .returning();
    if (!made) throw new Error("Setup failed.");
    return made.id;
  };

  beforeAll(async () => {
    // The addresses 198.18.7.x are for tests. Only this file uses them.
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.18.7.%'`);
  });

  afterAll(async () => {
    const rows =
      emails.length === 0 ? [] : await db.select().from(user).where(inArray(user.email, emails));
    const userIds = rows.map((row) => row.id);
    if (userIds.length > 0) {
      const memberRows = await db.select().from(members).where(inArray(members.userId, userIds));
      const accountIds = [...new Set(memberRows.map((row) => row.accountId))];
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
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.18.7.%'`);
    await close();
  });

  it("lists, changes a role and removes a person with the cookie, and keeps the last owner", async () => {
    const owner = await signUp("boss");
    const helper = await signUp("helper");
    const helperMember = await moveInto(helper, owner.accountId, "admin");
    const headers = { cookie: owner.cookie, origin: APP };

    const list = await call("/v1/team/members", { headers });
    expect(list.status, list.text).toBe(200);
    const page = json(list.text) as { data: Array<{ id: string; role: string }> };
    expect(page.data.map((m) => m.id).sort()).toEqual([owner.memberId, helperMember].sort());

    const changed = await call(`/v1/team/members/${helperMember}/role`, {
      method: "POST",
      body: { role: "marketer" },
      headers,
    });
    expect(changed.status, changed.text).toBe(200);
    expect(json(changed.text)).toEqual({ id: helperMember, role: "marketer", changed: true });

    const stuck = await call(`/v1/team/members/${owner.memberId}/role`, {
      method: "POST",
      body: { role: "admin" },
      headers,
    });
    expect(stuck.status, stuck.text).toBe(409);
    expect(json(stuck.text).error).toMatchObject({ code: "last_owner" });

    const removed = await call(`/v1/team/members/${helperMember}`, { method: "DELETE", headers });
    expect(removed.status, removed.text).toBe(200);
    expect(json(removed.text)).toEqual({ id: helperMember, removed: true });
    const again = await call(`/v1/team/members/${helperMember}`, { method: "DELETE", headers });
    expect(again.status).toBe(404);
  });

  it("reads one page at a time through the Worker, and follows the cursor", async () => {
    const owner = await signUp("boss");
    const second = await signUp("second");
    const third = await signUp("third");
    const secondMember = await moveInto(second, owner.accountId, "admin");
    const thirdMember = await moveInto(third, owner.accountId, "admin");
    const headers = { cookie: owner.cookie, origin: APP };
    const first = await call("/v1/team/members?limit=2", { headers });
    expect(first.status, first.text).toBe(200);
    const one = json(first.text) as { data: Array<{ id: string }>; nextCursor: string | null };
    // Newest first: the third person joined last.
    expect(one.data.map((m) => m.id)).toEqual([thirdMember, secondMember]);
    expect(one.nextCursor).not.toBeNull();
    const next = await call(`/v1/team/members?limit=2&cursor=${one.nextCursor}`, { headers });
    const two = json(next.text) as { data: Array<{ id: string }>; nextCursor: string | null };
    expect(two.data.map((m) => m.id)).toEqual([owner.memberId]);
    expect(two.nextCursor).toBeNull();
    const bad = await call("/v1/team/members?limit=0", { headers });
    expect(bad.status).toBe(400);
    expect(json(bad.text).error).toMatchObject({ code: "invalid_limit" });
  });

  it("refuses a call from a web address that is not trusted, and changes nothing", async () => {
    const owner = await signUp("boss");
    const helper = await signUp("helper");
    const helperMember = await moveInto(helper, owner.accountId, "admin");
    for (const origin of [undefined, "https://evil.example.test"]) {
      const headers = { cookie: owner.cookie, ...(origin === undefined ? {} : { origin }) };
      const res = await call(`/v1/team/members/${helperMember}`, { method: "DELETE", headers });
      expect(res.status).toBe(403);
      expect(json(res.text).error).toMatchObject({ code: "invalid_origin" });
      const role = await call(`/v1/team/members/${helperMember}/role`, {
        method: "POST",
        body: { role: "developer" },
        headers,
      });
      expect(role.status).toBe(403);
    }
    const [row] = await db.select().from(members).where(eq(members.id, helperMember));
    expect(row?.role).toBe("admin");
  });

  it("answers a key, and a call with no sign-in, with 401 not_signed_in", async () => {
    const owner = await signUp("boss");
    for (const headers of [{}, { authorization: "Bearer sk_nonsense" }]) {
      for (const [method, path] of [
        ["GET", "/v1/team/members"],
        ["DELETE", `/v1/team/members/${owner.memberId}`],
      ] as const) {
        const res = await call(path, { method, headers: { origin: APP, ...headers } });
        expect(res.status, `${method} ${path}`).toBe(401);
        expect(json(res.text).error).toMatchObject({ code: "not_signed_in" });
      }
    }
  });
});
