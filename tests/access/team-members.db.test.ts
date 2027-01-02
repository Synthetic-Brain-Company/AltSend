import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../../apps/api/src/app.ts";
import { createAuth, personFromRequest } from "../../packages/auth/src/index.ts";
import * as core from "../../packages/core/src/index.ts";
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
} from "../../packages/db/src/index.ts";

// The team routes (D-149) through the real app, the real sign-in and a real Postgres. The generic
// tests for every route for a person are in `person-access.db.test.ts`. These tests hold what is
// special to the team: a role change and a removal act at once on the next call of the same
// cookie, and the last owner stays.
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

describe("the team routes, with a real sign-in", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const auth = createAuth({
    db,
    config: { secret: "t".repeat(40), baseUrl: BASE, trustedOrigins: [BASE, APP] },
  });
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 0;
  const ip = () => `100.64.77.${(ipCounter++ % 250) + 1}`;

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
    listTeamMembers: (caller: core.PersonCaller, input: core.ListTeamMembersInput) =>
      core.listTeamMembersAs(db, caller, input),
    changeMemberRole: (caller: core.PersonCaller, input: { memberId: string; role: string }) =>
      core.changeMemberRoleAs(db, caller, input),
    removeMember: (caller: core.PersonCaller, input: { memberId: string }) =>
      core.removeMemberAs(db, caller, input),
    // GET /v1/me lists the accounts of the person (D-153).
    listMyAccounts: (userId: string) => core.listMyAccounts(db, userId),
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
    return {
      cookie,
      userId: person?.id ?? "",
      accountId: member?.accountId ?? "",
      memberId: member?.id ?? "",
    };
  }

  // Puts a signed-up person into the account of another person, as their only place. There is no
  // invite yet, so this is the one way to make a team in a test.
  async function moveInto(person: { userId: string }, accountId: string, role: core.PersonRole) {
    await db.delete(members).where(eq(members.userId, person.userId));
    const [made] = await db
      .insert(members)
      .values({ accountId, userId: person.userId, role })
      .returning();
    if (!made) throw new Error("Setup failed.");
    return made.id;
  }

  const call = (
    method: string,
    path: string,
    cookie: string,
    body: unknown = undefined,
  ): Promise<Response> =>
    Promise.resolve(
      app.request(path, {
        method,
        headers: { "content-type": "application/json", origin: APP, cookie },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const meOf = async (cookie: string) =>
    (await (await call("GET", "/v1/me", cookie)).json()) as {
      accountId: string;
      role: string;
    };

  // The entries about the team. A new account has its own `account.created` entry, which is not
  // part of these tests.
  const teamLog = async (accountId: string) =>
    (
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId))
    ).filter((entry) => entry.action.startsWith("member."));

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.77.%'`);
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
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.77.%'`);
    await close();
  });

  it("lists the team with a cookie, with the address of each person, for their own account only", async () => {
    const owner = await signUp("lister");
    const stranger = await signUp("stranger");
    const helper = await signUp("helper");
    await moveInto(helper, owner.accountId, "developer");
    const res = await call("GET", "/v1/team/members", owner.cookie);
    expect(res.status).toBe(200);
    const page = (await res.json()) as {
      data: Array<{ userId: string; role: string; email: string; accountId: string }>;
    };
    expect(page.data.map((m) => m.userId).sort()).toEqual([owner.userId, helper.userId].sort());
    expect(page.data.every((m) => m.accountId === owner.accountId)).toBe(true);
    expect(page.data.find((m) => m.userId === helper.userId)?.role).toBe("developer");
    expect(JSON.stringify(page)).not.toContain(stranger.userId);
    expect(JSON.stringify(page)).toContain(emails[2] ?? "missing");
    expect(JSON.stringify(page)).not.toContain(emails[1] ?? "missing");
  });

  it("acts at once on the next call of the same cookie when a role is changed", async () => {
    const owner = await signUp("boss");
    const helper = await signUp("helper");
    const helperMember = await moveInto(helper, owner.accountId, "admin");
    expect((await call("GET", "/v1/team/members", helper.cookie)).status).toBe(200);
    expect(await meOf(helper.cookie)).toMatchObject({ accountId: owner.accountId, role: "admin" });

    const changed = await call("POST", `/v1/team/members/${helperMember}/role`, owner.cookie, {
      role: "developer",
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ id: helperMember, role: "developer", changed: true });

    // The same cookie, no new sign-in: the role is read from the table on each call.
    expect(await meOf(helper.cookie)).toMatchObject({ role: "developer" });
    const refused = await call("GET", "/v1/team/members", helper.cookie);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("missing_role");
    const refusedWrite = await call("DELETE", `/v1/team/members/${owner.memberId}`, helper.cookie);
    expect(refusedWrite.status).toBe(403);
  });

  it("takes the account away from a removed person on the next call of the same cookie", async () => {
    const owner = await signUp("boss");
    const helper = await signUp("helper");
    const helperMember = await moveInto(helper, owner.accountId, "admin");
    expect((await meOf(helper.cookie)).accountId).toBe(owner.accountId);

    const removed = await call("DELETE", `/v1/team/members/${helperMember}`, owner.cookie);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ id: helperMember, removed: true });

    // The sign-in stays. The person lands in a workspace of their own, never in the old account.
    const after = await meOf(helper.cookie);
    expect(after.accountId).not.toBe(owner.accountId);
    const list = await call("GET", "/v1/team/members", helper.cookie);
    expect(list.status).toBe(200);
    const text = JSON.stringify(await list.json());
    expect(text).not.toContain(owner.userId);
    // The old account still has its owner, and no longer has the helper.
    const team = await call("GET", "/v1/team/members", owner.cookie);
    const ids = ((await team.json()) as { data: Array<{ userId: string }> }).data.map(
      (m) => m.userId,
    );
    expect(ids).toEqual([owner.userId]);
  });

  it("keeps the last owner: a person cannot demote or remove themselves, and nothing changes", async () => {
    const owner = await signUp("only-owner");
    const demote = await call("POST", `/v1/team/members/${owner.memberId}/role`, owner.cookie, {
      role: "admin",
    });
    expect(demote.status).toBe(409);
    expect(((await demote.json()) as { error: { code: string } }).error.code).toBe("last_owner");
    const remove = await call("DELETE", `/v1/team/members/${owner.memberId}`, owner.cookie);
    expect(remove.status).toBe(409);
    expect(await meOf(owner.cookie)).toMatchObject({ accountId: owner.accountId, role: "owner" });
    expect(await teamLog(owner.accountId)).toHaveLength(0);
  });

  it("lets an owner hand the account over: make a second owner, then step down", async () => {
    const owner = await signUp("first");
    const helper = await signUp("second");
    const helperMember = await moveInto(helper, owner.accountId, "admin");
    const up = await call("POST", `/v1/team/members/${helperMember}/role`, owner.cookie, {
      role: "owner",
    });
    expect(up.status).toBe(200);
    const down = await call("POST", `/v1/team/members/${owner.memberId}/role`, owner.cookie, {
      role: "developer",
    });
    expect(down.status).toBe(200);
    expect(await meOf(helper.cookie)).toMatchObject({ role: "owner" });
    expect(await meOf(owner.cookie)).toMatchObject({ role: "developer" });
    // Now the helper is the only owner, and cannot step down.
    const stuck = await call("POST", `/v1/team/members/${helperMember}/role`, helper.cookie, {
      role: "admin",
    });
    expect(stuck.status).toBe(409);
  });

  it("writes one entry for each change to the log of the account, by ID and with no address", async () => {
    const owner = await signUp("logger");
    const helper = await signUp("helper");
    const helperMember = await moveInto(helper, owner.accountId, "marketer");
    await call("POST", `/v1/team/members/${helperMember}/role`, owner.cookie, { role: "admin" });
    await call("POST", `/v1/team/members/${helperMember}/role`, owner.cookie, { role: "admin" });
    await call("DELETE", `/v1/team/members/${helperMember}`, owner.cookie);
    await call("DELETE", `/v1/team/members/${helperMember}`, owner.cookie);
    const log = await teamLog(owner.accountId);
    expect(log.map((entry) => entry.action).sort()).toEqual([
      "member.removed",
      "member.role_changed.admin",
    ]);
    for (const entry of log) {
      expect(entry).toMatchObject({
        actorType: "person",
        actorId: owner.userId,
        targetType: "member",
        targetId: helperMember,
      });
    }
    expect(JSON.stringify(log)).not.toContain("@");
  });
});
