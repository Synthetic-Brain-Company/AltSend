import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../../apps/api/src/app.ts";
import { type ContractRoute, ROUTES } from "../../apps/api/src/contract/routes.ts";
import { createAuth, personFromRequest } from "../../packages/auth/src/index.ts";
import * as core from "../../packages/core/src/index.ts";
import {
  account,
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  approvalRequests,
  createDb,
  eq,
  inArray,
  isNull,
  memberInvites,
  members,
  rateLimit,
  session,
  sql,
  streamPauses,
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
// A route that cannot work with an empty body gets a sample body here (D-149). Every check below
// sends it, so the route is held to the same checks as the others.
const SAMPLE_BODIES: Record<string, unknown> = {
  "POST /v1/team/members/{id}/role": { role: "marketer" },
  // The invite routes (D-153). The accept route gets its own body from the target, because its
  // token is new for each call.
  "POST /v1/team/invites": { email: "invitee@example.org", role: "developer" },
};
// These answers hold no ID of the account of the person, by design: an invite names no account,
// and the accept answer names the account that the person joined. The dedicated test
// `team-invites.db.test.ts` holds them to "own account only" (D-153).
const ANSWER_HAS_NO_OWN_ACCOUNT = new Set([
  "POST /v1/team/invites",
  "GET /v1/team/invites",
  "POST /v1/invites/accept",
]);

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

  // The app with the real sign-in behind the person check, and the real core functions behind
  // each route.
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
    approveApproval: (caller: core.PersonCaller, input: { approvalId: string; note?: string }) =>
      core.decideApprovalAs(db, caller, { ...input, decision: "approve" }),
    rejectApproval: (caller: core.PersonCaller, input: { approvalId: string; note?: string }) =>
      core.decideApprovalAs(db, caller, { ...input, decision: "reject" }),
    liftPause: (caller: core.PersonCaller, input: { pauseId: string }) =>
      core.liftPauseAs(db, caller, input),
    listTeamMembers: (caller: core.PersonCaller, input: core.ListTeamMembersInput) =>
      core.listTeamMembersAs(db, caller, input),
    changeMemberRole: (caller: core.PersonCaller, input: { memberId: string; role: string }) =>
      core.changeMemberRoleAs(db, caller, input),
    removeMember: (caller: core.PersonCaller, input: { memberId: string }) =>
      core.removeMemberAs(db, caller, input),
    // The invite routes and the list of accounts of GET /v1/me (D-153). There is no mail here: the
    // door that sends the email is tested in `apps/api/src/invites.workers.test.ts`.
    inviteMember: async (caller: core.PersonCaller, input: core.InviteMemberInput) => {
      const made = await core.inviteMemberAs(db, caller, input, { perDay: 20 });
      return made.ok ? { ok: true, invite: made.invite, duplicate: made.token === null } : made;
    },
    listInvites: (caller: core.PersonCaller, input: core.ListInvitesInput) =>
      core.listInvitesAs(db, caller, input),
    revokeInvite: (caller: core.PersonCaller, input: { inviteId: string }) =>
      core.revokeInviteAs(db, caller, input),
    acceptInvite: (caller: core.PersonCaller, input: { token: string }) =>
      core.acceptInviteAs(db, caller, input),
    listMyAccounts: (userId: string) => core.listMyAccounts(db, userId),
  } as unknown as AppDeps);
  // Accounts that a test makes only to hold an invite. They are removed at the end.
  const extraAccountIds: string[] = [];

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

  // What a route works on. A route with `{id}` gets a thing of the account that is given, which a
  // call can change: a request that waits for a person, or a pause that is on.
  type Target = {
    path: string;
    untouched: () => Promise<boolean>;
    // A body that only this target can have, such as the token of an invite. It wins over the
    // sample body.
    body?: unknown;
  };
  async function targetFor(route: ContractRoute, accountId: string): Promise<Target> {
    if (
      route.path === "/v1/me" ||
      route.path === "/v1/team/members" ||
      route.path === "/v1/team/invites"
    ) {
      return { path: route.path, untouched: async () => true };
    }
    if (route.path === "/v1/team/invites/{id}") {
      // An open invite of the account that is given.
      const [invite] = await db
        .insert(memberInvites)
        .values({
          accountId,
          email: `open-${run}-${++counter}@example.org`,
          role: "developer",
          tokenHash: `hash-${run}-${counter}`,
          expiresAt: new Date(Date.now() + 86_400_000),
        })
        .returning();
      if (!invite) throw new Error("Setup failed.");
      return {
        path: route.path.replace("{id}", invite.id),
        untouched: async () => {
          const [now] = await db
            .select()
            .from(memberInvites)
            .where(eq(memberInvites.id, invite.id));
          return now?.revokedAt === null;
        },
      };
    }
    if (route.path === "/v1/invites/accept") {
      // An invite of another account, for the address of the person of the account that is given.
      const [owner] = await db
        .select({ email: user.email })
        .from(members)
        .innerJoin(user, eq(user.id, members.userId))
        .where(eq(members.accountId, accountId));
      const [other] = await db
        .insert(accounts)
        .values({ name: `Example invite ${run} ${++counter}` })
        .returning();
      if (!owner || !other) throw new Error("Setup failed.");
      extraAccountIds.push(other.id);
      const token = core.makeInviteToken();
      const [invite] = await db
        .insert(memberInvites)
        .values({
          accountId: other.id,
          email: owner.email.toLowerCase(),
          role: "developer",
          tokenHash: await core.hashKeySecret(token),
          expiresAt: new Date(Date.now() + 86_400_000),
        })
        .returning();
      if (!invite) throw new Error("Setup failed.");
      return {
        path: route.path,
        body: { token },
        untouched: async () => {
          const [now] = await db
            .select()
            .from(memberInvites)
            .where(eq(memberInvites.id, invite.id));
          return now?.acceptedAt === null;
        },
      };
    }
    if (route.path.startsWith("/v1/team/members/{id}")) {
      // A developer in the account that is given. Both an owner and an admin may change or remove
      // one, so every listed role can call the route.
      const helperEmail = `helper-${run}-${++counter}@example.org`;
      emails.push(helperEmail);
      const [helper] = await db
        .insert(user)
        .values({ name: "Example helper", email: helperEmail })
        .returning();
      if (!helper) throw new Error("Setup failed.");
      const [member] = await db
        .insert(members)
        .values({ accountId, userId: helper.id, role: "developer" })
        .returning();
      if (!member) throw new Error("Setup failed.");
      return {
        path: route.path.replace("{id}", member.id),
        untouched: async () => {
          const [now] = await db.select().from(members).where(eq(members.id, member.id));
          return now?.role === "developer";
        },
      };
    }
    if (route.path.startsWith("/v1/approvals/{id}/")) {
      const opened = await core.openApproval(db, {
        accountId,
        actor: { type: "system" },
        kind: "broadcast_send",
        subjectType: "broadcast",
        subjectId: `bct_${counter++}${run}`.slice(0, 40),
        summary: "Send the example broadcast.",
      });
      if (!opened.ok) throw new Error("Setup failed.");
      return {
        path: route.path.replace("{id}", opened.approvalId),
        untouched: async () => {
          const [row] = await db
            .select()
            .from(approvalRequests)
            .where(eq(approvalRequests.id, opened.approvalId));
          return row?.status === "pending" && row.decidedById === null;
        },
      };
    }
    if (route.path === "/v1/streams/pauses/{id}/lift") {
      const [row] = await db
        .insert(streamPauses)
        .values({ accountId, stream: "marketing", reason: "bounce_rate" })
        .onConflictDoNothing()
        .returning();
      // Another test of this file may have a pause on already: take the active one.
      const [active] = row
        ? [row]
        : await db
            .select()
            .from(streamPauses)
            .where(and(eq(streamPauses.accountId, accountId), isNull(streamPauses.liftedAt)));
      if (!active) throw new Error("Setup failed.");
      return {
        path: route.path.replace("{id}", active.id),
        untouched: async () => {
          const [now] = await db.select().from(streamPauses).where(eq(streamPauses.id, active.id));
          return now?.liftedAt === null;
        },
      };
    }
    throw new Error(`No target is set up for ${route.path}. Add one here.`);
  }

  const send = (
    route: ContractRoute,
    headers: Record<string, string>,
    body: unknown = undefined,
    path: string = route.path,
  ) =>
    app.request(path, {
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
      const accountIds = [...memberRows.map((row) => row.accountId), ...extraAccountIds];
      await db.delete(members).where(inArray(members.userId, userIds));
      if (accountIds.length > 0) {
        await db
          .delete(activityLogEntries)
          .where(inArray(activityLogEntries.accountId, accountIds));
        await db.delete(memberInvites).where(inArray(memberInvites.accountId, accountIds));
        await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
        await db.delete(streamPauses).where(inArray(streamPauses.accountId, accountIds));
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
      const body = unsafe ? (SAMPLE_BODIES[name(route)] ?? {}) : undefined;
      // A call that changes something must carry a trusted `Origin`.
      const origin = unsafe ? { origin: APP } : {};
      const hasId = route.path.includes("{id}");

      it("answers 401 not_signed_in with no cookie, a bad cookie, and the cookie of a signed-out person, and changes nothing", async () => {
        const gone = await signUp("gone");
        const target = await targetFor(route, gone.accountId);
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
          const response = await send(
            route,
            { ...origin, ...(cookie ? { cookie } : {}) },
            target.body ?? body,
            target.path,
          );
          expect(response.status, String(cookie)).toBe(401);
          expect(await codeOf(response)).toBe("not_signed_in");
        }
        expect(await target.untouched()).toBe(true);
      });

      it("answers 401 not_signed_in to an API key, even one with every scope, and changes nothing", async () => {
        const made = await signUp("keyholder");
        const target = await targetFor(route, made.accountId);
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
          target.body ?? body,
          target.path,
        );
        expect(response.status).toBe(401);
        expect(await codeOf(response)).toBe("not_signed_in");
        expect(await target.untouched()).toBe(true);
      });

      it("lets every listed role in", async () => {
        for (const role of route.roles ?? []) {
          const made = await signUp(`role-${role}`);
          await db.update(members).set({ role }).where(eq(members.userId, made.userId));
          const target = await targetFor(route, made.accountId);
          const response = await send(
            route,
            { ...origin, cookie: made.cookie },
            target.body ?? body,
            target.path,
          );
          expect(response.status, `${role}: ${await response.clone().text()}`).toBeLessThan(400);
        }
      });

      it("refuses every role that is not listed with 403 missing_role, and changes nothing", async () => {
        for (const role of core.PERSON_ROLES.filter((r) => !route.roles?.includes(r))) {
          const made = await signUp(`no-${role}`);
          await db.update(members).set({ role }).where(eq(members.userId, made.userId));
          const target = await targetFor(route, made.accountId);
          const response = await send(
            route,
            { ...origin, cookie: made.cookie },
            target.body ?? body,
            target.path,
          );
          expect(response.status, role).toBe(403);
          expect(await codeOf(response)).toBe("missing_role");
          expect(await target.untouched(), role).toBe(true);
        }
      });

      it("gives each person the answer for their own account only", async () => {
        if (hasId || ANSWER_HAS_NO_OWN_ACCOUNT.has(name(route))) return;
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

      it("gives another account's thing the same 404 as one that does not exist, and changes nothing", async () => {
        if (!hasId) return;
        const a = await signUp("owner-a");
        const b = await signUp("owner-b");
        const theirs = await targetFor(route, b.accountId);
        const real = await send(route, { ...origin, cookie: a.cookie }, body, theirs.path);
        const missing = await send(
          route,
          { ...origin, cookie: a.cookie },
          body,
          route.path.replace(
            "{id}",
            `${theirs.path
              .split("/")
              .find((p) => /^[a-z]{3}_/.test(p))
              ?.slice(0, 4)}${"z".repeat(24)}`,
          ),
        );
        expect(real.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(await real.json()).toEqual(await missing.json());
        expect(await theirs.untouched()).toBe(true);
      });

      it("refuses a call that changes something from a web address that is not trusted, and changes nothing", async () => {
        if (!unsafe) return;
        const made = await signUp("origin");
        const target = await targetFor(route, made.accountId);
        for (const bad of [
          undefined,
          "https://evil.example.test",
          "null",
          `${APP}.evil.example.test`,
        ]) {
          const response = await send(
            route,
            { cookie: made.cookie, ...(bad ? { origin: bad } : {}) },
            target.body ?? body,
            target.path,
          );
          expect(response.status, String(bad)).toBe(403);
          expect(await codeOf(response)).toBe("invalid_origin");
        }
        expect(await target.untouched()).toBe(true);
      });

      it("changes nothing in the log of the person on a refused call", async () => {
        const made = await signUp("quiet");
        const target = await targetFor(route, made.accountId);
        const count = async () =>
          (
            await db
              .select()
              .from(activityLogEntries)
              .where(eq(activityLogEntries.accountId, made.accountId))
          ).length;
        const before = await count();
        await send(route, { ...origin }, target.body ?? body, target.path);
        await send(route, { cookie: "nonsense", ...origin }, target.body ?? body, target.path);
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
