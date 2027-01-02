import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../../apps/api/src/app.ts";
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
  memberInvites,
  members,
  rateLimit,
  session,
  sql,
  user,
} from "../../packages/db/src/index.ts";

// Team invites (D-153) through the real app, the real sign-in and a real Postgres. The generic
// tests for every route for a person are in `person-access.db.test.ts`. These tests hold what is
// special to invites: a person sees only the invites of the account they picked, the role in the
// account they joined decides, a removed person loses the account at once, and a key never opens
// a route.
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

describe("team invites, with a real sign-in", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const auth = createAuth({
    db,
    config: { secret: "i".repeat(40), baseUrl: BASE, trustedOrigins: [BASE, APP] },
  });
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 0;
  const ip = () => `100.64.80.${(ipCounter++ % 250) + 1}`;
  // The token of each invite, by ID. The real door gives it to the email and nowhere else. Here
  // the test plays the part of the door.
  const tokens = new Map<string, string>();

  const app = createApp({
    maxRequestBytes: 100_000,
    authenticate: (secret: string) => core.authenticateApiKey(db, secret),
    authenticatePerson: async (request: Request) => {
      const found = await personFromRequest(auth, db, request, [BASE, APP]);
      if (found.ok) return found;
      if (found.reason === "account_not_found") {
        return { ok: false, error: { code: "not_found", message: "No such account." } };
      }
      return found.reason === "invalid_origin"
        ? { ok: false, error: { code: "invalid_origin", message: "From the dashboard only." } }
        : { ok: false, error: { code: "not_signed_in", message: "Sign in to do this." } };
    },
    listTeamMembers: (caller: core.PersonCaller, input: core.ListTeamMembersInput) =>
      core.listTeamMembersAs(db, caller, input),
    removeMember: (caller: core.PersonCaller, input: { memberId: string }) =>
      core.removeMemberAs(db, caller, input),
    inviteMember: async (caller: core.PersonCaller, input: core.InviteMemberInput) => {
      const made = await core.inviteMemberAs(db, caller, input, { perDay: 20 });
      if (!made.ok) return made;
      if (made.token !== null) tokens.set(made.invite.id, made.token);
      return { ok: true, invite: made.invite, duplicate: made.token === null };
    },
    listInvites: (caller: core.PersonCaller, input: core.ListInvitesInput) =>
      core.listInvitesAs(db, caller, input),
    revokeInvite: (caller: core.PersonCaller, input: { inviteId: string }) =>
      core.revokeInviteAs(db, caller, input),
    acceptInvite: (caller: core.PersonCaller, input: { token: string }) =>
      core.acceptInviteAs(db, caller, input),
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
    return { email, cookie, userId: person?.id ?? "", accountId: member?.accountId ?? "" };
  }

  const call = (
    method: string,
    path: string,
    cookie: string,
    body: unknown = undefined,
    headers: Record<string, string> = {},
  ): Promise<Response> =>
    Promise.resolve(
      app.request(path, {
        method,
        headers: { "content-type": "application/json", origin: APP, cookie, ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const codeOf = async (response: Response) =>
    ((await response.json()) as { error?: { code?: string } }).error?.code;

  // An owner invites a person who has an account of their own, and the person accepts.
  async function join(
    owner: { cookie: string; accountId: string },
    person: { cookie: string; email: string },
    role: string,
  ) {
    const made = await call("POST", "/v1/team/invites", owner.cookie, {
      email: person.email,
      role,
    });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const accepted = await call("POST", "/v1/invites/accept", person.cookie, {
      token: tokens.get(id),
    });
    expect(accepted.status).toBe(200);
    return id;
  }

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.80.%'`);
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
        await db.delete(memberInvites).where(inArray(memberInvites.accountId, accountIds));
        await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
        await db
          .delete(activityLogEntries)
          .where(inArray(activityLogEntries.accountId, accountIds));
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.80.%'`);
    await close();
  });

  it("shows each account only its own invites, and never another account's", async () => {
    const a = await signUp("list-a");
    const b = await signUp("list-b");
    const madeA = await call("POST", "/v1/team/invites", a.cookie, {
      email: `x-${run}@example.org`,
      role: "admin",
    });
    const madeB = await call("POST", "/v1/team/invites", b.cookie, {
      email: `y-${run}@example.org`,
      role: "admin",
    });
    const idA = ((await madeA.json()) as { id: string }).id;
    const idB = ((await madeB.json()) as { id: string }).id;
    const listA = await (await call("GET", "/v1/team/invites", a.cookie)).text();
    const listB = await (await call("GET", "/v1/team/invites", b.cookie)).text();
    expect(listA).toContain(idA);
    expect(listA).not.toContain(idB);
    expect(listB).toContain(idB);
    expect(listB).not.toContain(idA);
    // An invite of another account cannot be ended, and looks the same as one that is not there.
    const theirs = await call("DELETE", `/v1/team/invites/${idB}`, a.cookie);
    const missing = await call("DELETE", `/v1/team/invites/inv_${"z".repeat(24)}`, a.cookie);
    expect(theirs.status).toBe(404);
    expect(await theirs.json()).toEqual(await missing.json());
    const [row] = await db.select().from(memberInvites).where(eq(memberInvites.id, idB));
    expect(row?.revokedAt).toBeNull();
  });

  it("uses the role of the account that the person picked, not the role in another account", async () => {
    const owner = await signUp("role-owner");
    const person = await signUp("role-person");
    await join(owner, person, "marketer");
    // In their own account the person is an owner: they may invite.
    const own = await call("GET", "/v1/team/invites", person.cookie);
    expect(own.status).toBe(200);
    // In the account they joined they are a marketer: they may not, and nothing is saved.
    const picked = { "x-account-id": owner.accountId };
    const list = await call("GET", "/v1/team/invites", person.cookie, undefined, picked);
    expect(list.status).toBe(403);
    expect(await codeOf(list)).toBe("missing_role");
    const before = await db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.accountId, owner.accountId));
    const made = await call(
      "POST",
      "/v1/team/invites",
      person.cookie,
      { email: `z-${run}@example.org`, role: "admin" },
      picked,
    );
    expect(made.status).toBe(403);
    const after = await db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.accountId, owner.accountId));
    expect(after).toHaveLength(before.length);
  });

  it("gives the role of the invite and no more, and never owner", async () => {
    const owner = await signUp("max-owner");
    const refused = await call("POST", "/v1/team/invites", owner.cookie, {
      email: `o-${run}@example.org`,
      role: "owner",
    });
    expect(refused.status).toBe(400);
    expect(await codeOf(refused)).toBe("invalid_role");
    const person = await signUp("max-person");
    await join(owner, person, "admin");
    const me = (await (
      await call("GET", "/v1/me", person.cookie, undefined, { "x-account-id": owner.accountId })
    ).json()) as { role: string };
    expect(me.role).toBe("admin");
  });

  it("takes the account away at once when the person is removed, and for a changed role", async () => {
    const owner = await signUp("gone-owner");
    const person = await signUp("gone-person");
    await join(owner, person, "admin");
    const picked = { "x-account-id": owner.accountId };
    expect((await call("GET", "/v1/team/members", person.cookie, undefined, picked)).status).toBe(
      200,
    );
    await db.update(members).set({ role: "developer" }).where(eq(members.userId, person.userId));
    // The change above also touched the own account of the person: put it back.
    await db.update(members).set({ role: "owner" }).where(eq(members.accountId, person.accountId));
    const demoted = await call("GET", "/v1/team/members", person.cookie, undefined, picked);
    expect(demoted.status).toBe(403);
    const [joined] = await db.select().from(members).where(eq(members.accountId, owner.accountId));
    const all = await db.select().from(members).where(eq(members.accountId, owner.accountId));
    const theirs = all.find((row) => row.userId === person.userId);
    expect(theirs).toBeDefined();
    expect(joined).toBeDefined();
    const removed = await call("DELETE", `/v1/team/members/${theirs?.id}`, owner.cookie);
    expect(removed.status).toBe(200);
    const gone = await call("GET", "/v1/team/members", person.cookie, undefined, picked);
    expect(gone.status).toBe(404);
    expect(await codeOf(gone)).toBe("not_found");
  });

  it("does not let a key, even one with every scope, use any of the four routes", async () => {
    const owner = await signUp("key-owner");
    const made = await core.createApiKey(db, {
      accountId: owner.accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes: [...core.API_KEY_SCOPES],
    });
    if (!made.ok) throw new Error("Setup failed.");
    const bearer = {
      authorization: `Bearer ${made.key.secret}`,
      "content-type": "application/json",
    };
    const open = await db
      .insert(memberInvites)
      .values({
        accountId: owner.accountId,
        email: `open-${run}@example.org`,
        role: "developer",
        tokenHash: `hash-${run}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    const id = open[0]?.id ?? "";
    const tries: Array<[string, string, unknown]> = [
      ["POST", "/v1/team/invites", { email: `k-${run}@example.org`, role: "admin" }],
      ["GET", "/v1/team/invites", undefined],
      ["DELETE", `/v1/team/invites/${id}`, undefined],
      ["POST", "/v1/invites/accept", { token: "A".repeat(43) }],
    ];
    for (const [method, path, body] of tries) {
      const response = await app.request(path, {
        method,
        headers: { ...bearer, origin: APP },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(await codeOf(response)).toBe("not_signed_in");
    }
    const rows = await db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.accountId, owner.accountId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).toBeNull();
  });

  it("writes who invited, ended and joined to the log, by ID, and never an address or a token", async () => {
    const owner = await signUp("log-owner");
    const person = await signUp("log-person");
    const id = await join(owner, person, "developer");
    await call("POST", "/v1/team/invites", owner.cookie, {
      email: `later-${run}@example.org`,
      role: "marketer",
    });
    const later = (
      await db.select().from(memberInvites).where(eq(memberInvites.accountId, owner.accountId))
    ).find((row) => row.email.startsWith("later-"));
    await call("DELETE", `/v1/team/invites/${later?.id}`, owner.cookie);
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, owner.accountId));
    const actions = log.map((row) => row.action).sort();
    expect(actions).toEqual(
      expect.arrayContaining([
        "invite.created.developer",
        "invite.created.marketer",
        "invite.revoked",
        "member.joined.developer",
      ]),
    );
    const text = JSON.stringify(log);
    expect(text).not.toContain("example.org");
    expect(text).not.toContain(tokens.get(id) ?? "no-token");
  });
});
