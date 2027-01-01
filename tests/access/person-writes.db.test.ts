import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../../apps/api/src/app.ts";
import { errorsOf, ROUTES } from "../../apps/api/src/contract/routes.ts";
import { createAuth, personFromRequest } from "../../packages/auth/src/index.ts";
import * as core from "../../packages/core/src/index.ts";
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
} from "../../packages/db/src/index.ts";

// What a signed-in person may change with the cookie (D-146, CLAUDE.md rules 2 and 8). The tests
// go through the real app, the real sign-in, the real core functions and a real Postgres.
//
// 1. The role gives the write scopes: every write route, for every role, is checked against the
//    scopes of the role, so no role does more than its list says.
// 2. A call that changes something needs a trusted `Origin`, and a key in the header always wins.
// 3. The log names the person as a person. Another account's data answers 404.
// 4. The approval gate is not skipped: a delete still waits for a person to decide.
// 5. The contract table and the app agree on which routes a person may call.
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
const ROLES = core.PERSON_ROLES;

describe("a signed-in person changes things with the cookie", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const auth = createAuth({
    db,
    config: { secret: "w".repeat(40), baseUrl: BASE, trustedOrigins: [BASE, APP] },
  });
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 0;
  const ip = () => `198.51.100.${(ipCounter++ % 200) + 20}`;

  const app = createApp({
    maxRequestBytes: 100_000,
    authenticate: (secret: string) => core.authenticateApiKey(db, secret),
    authenticatePerson: async (request: Request) => {
      const found = await personFromRequest(auth, db, request, [BASE, APP]);
      return found.ok
        ? found
        : {
            ok: false,
            error: {
              code: found.reason === "invalid_origin" ? "invalid_origin" : "not_signed_in",
              message: "Sign in to do this.",
            },
          };
    },
    // The real core function. A caller without `emails:send` is refused by its first line. A caller
    // with it reaches a domain check that fails for this made-up sender, so nothing is sent.
    send: (caller: core.KeyCaller, input: core.SendAsInput) =>
      core.sendTransactionalAs(db, caller, input, {} as core.SendTransactionalDeps),
    createList: (caller: core.KeyCaller, input: { name: string }) =>
      core.createListAs(db, caller, input),
    renameList: (caller: core.KeyCaller, input: { listId: string; name: string }) =>
      core.renameListAs(db, caller, input),
    deleteList: (caller: core.KeyCaller, input: { listId: string }) =>
      core.deleteListAs(db, caller, input),
    upsertContact: (caller: core.KeyCaller, input: core.UpsertContactInput) =>
      core.upsertContactAs(db, caller, input),
    deleteContact: (caller: core.KeyCaller, input: { contactId: string }) =>
      core.deleteContactAs(db, caller, input),
    createKey: (caller: core.KeyCaller, input: core.CreateKeyAsInput) =>
      core.createKeyAs(db, caller, input),
    listKeys: (caller: core.KeyCaller, input: core.ListKeysInput) =>
      core.listKeysAs(db, caller, input),
    approveApproval: (person: core.PersonCaller, input: { approvalId: string; note?: string }) =>
      core.approveApprovalAs(db, person, input),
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
  type Person = Awaited<ReturnType<typeof signUp>>;

  const setRole = (person: Person, role: (typeof ROLES)[number]) =>
    db.update(members).set({ role }).where(eq(members.userId, person.userId));

  const change = (
    person: Person | null,
    method: string,
    path: string,
    body: unknown = {},
    extra: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        origin: APP,
        "content-type": "application/json",
        ...(person ? { cookie: person.cookie } : {}),
        ...extra,
      },
      ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }),
    });
  const codeOf = async (response: Response) =>
    ((await response.clone().json()) as { error?: { code?: string } }).error?.code;
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.51.100.%'`);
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
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.51.100.%'`);
    await close();
  });

  describe("the role gives the write scopes", () => {
    const PREFIX: Record<string, string> = {
      lists: "lst",
      contacts: "ctc",
      broadcasts: "bct",
      segments: "seg",
      templates: "tpl",
      keys: "key",
      domains: "dom",
      senders: "snd",
      approvals: "apr",
      emails: "msg",
      suppressions: "sup",
      pauses: "pau",
    };
    // The send routes read the body before they look at the scopes, so they need a valid one.
    const EMAIL = {
      from: "hello@example.com",
      to: "reader@example.org",
      subject: "Hi",
      text: "Hi",
    };
    const bodyFor = (path: string): unknown =>
      path === "/v1/emails" ? EMAIL : path === "/v1/emails/batch" ? { emails: [EMAIL] } : {};
    // A path with an ID that has the right shape for each `{name}`, so no route stops early on a
    // bad ID before it looks at the scopes.
    const concrete = (path: string) =>
      path.replace(/\/([a-z]+)\/\{[A-Za-z]+\}/g, (_all, segment: string) => {
        return `/${segment}/${PREFIX[segment] ?? "x"}_abcdefghijklmnopqrstuvwx`;
      });

    it("marks every route that changes something and is not only for a person", () => {
      const writes = ROUTES.filter((route) => route.method !== "get" && !route.roles);
      expect(writes.length).toBeGreaterThan(40);
      for (const route of writes) {
        expect(route.personWrite, `${route.method} ${route.path}`).toBe(true);
        expect(route.personRead, `${route.method} ${route.path}`).toBeUndefined();
        expect(route.scopes.length, route.path).toBeGreaterThan(0);
        expect(errorsOf(route), route.path).toEqual(
          expect.arrayContaining(["not_signed_in", "invalid_origin", "missing_scope"]),
        );
      }
      for (const route of ROUTES.filter((r) => r.personWrite === true)) {
        expect(route.method, route.path).not.toBe("get");
        expect(route.roles, route.path).toBeUndefined();
      }
    });

    for (const role of ROLES) {
      it(`gives a ${role} only the scopes of that role, on every route that changes something`, async () => {
        const person = await signUp(`matrix-${role}`);
        await setRole(person, role);
        const held = new Set<string>([
          ...core.PERSON_READ_SCOPES[role],
          ...core.PERSON_WRITE_SCOPES[role],
        ]);
        const wrong: string[] = [];
        for (const route of ROUTES.filter((r) => r.personWrite === true)) {
          const path = concrete(route.path);
          const response = await change(
            person,
            route.method.toUpperCase(),
            path,
            bodyFor(route.path),
          );
          const code = await codeOf(response);
          const lacks = route.scopes.some((scope) => !held.has(scope));
          const label = `${role} ${route.method} ${route.path} -> ${response.status} ${code}`;
          if (lacks && !(response.status === 403 && code === "missing_scope")) wrong.push(label);
          if (!lacks && (response.status === 401 || code === "missing_scope")) wrong.push(label);
        }
        expect(wrong).toEqual([]);
      });
    }
  });

  describe("the Origin and the key", () => {
    it("needs a trusted Origin for every change, and changes nothing without it", async () => {
      const person = await signUp("origin");
      const logged = (await logOf(person.accountId)).length;
      for (const origin of [undefined, "https://evil.example", "null"]) {
        const response = await app.request("/v1/lists", {
          method: "POST",
          headers: {
            cookie: person.cookie,
            "content-type": "application/json",
            ...(origin ? { origin } : {}),
          },
          body: JSON.stringify({ name: `Origin ${run}` }),
        });
        expect(response.status, String(origin)).toBe(403);
        expect(await codeOf(response), String(origin)).toBe("invalid_origin");
      }
      expect(await db.select().from(lists).where(eq(lists.accountId, person.accountId))).toEqual(
        [],
      );
      expect(await logOf(person.accountId)).toHaveLength(logged);
    });

    it("lets a key in the header win: the scopes of the key apply, not the role", async () => {
      const person = await signUp("key-wins");
      const made = await core.createApiKey(db, {
        accountId: person.accountId,
        actor: { type: "system" },
        name: "Example reader",
        scopes: ["lists:read"],
      });
      if (!made.ok) throw new Error("Setup failed.");
      const response = await change(
        person,
        "POST",
        "/v1/lists",
        { name: `Key ${run}` },
        {
          authorization: `Bearer ${made.key.secret}`,
        },
      );
      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("missing_scope");
      expect(await db.select().from(lists).where(eq(lists.accountId, person.accountId))).toEqual(
        [],
      );
    });

    it("answers not_signed_in for a bad cookie and invalid_key for none, and changes nothing", async () => {
      const person = await signUp("no-sign-in");
      const logged = (await logOf(person.accountId)).length;
      const bad = await change(
        { ...person, cookie: "__Secure-auth.session_token=nonsense" },
        "POST",
        "/v1/lists",
        { name: "x" },
      );
      expect(bad.status).toBe(401);
      expect(await codeOf(bad)).toBe("not_signed_in");
      const none = await change(null, "POST", "/v1/lists", { name: "x" });
      expect(none.status).toBe(401);
      expect(await codeOf(none)).toBe("invalid_key");
      expect(await logOf(person.accountId)).toHaveLength(logged);
    });
  });

  describe("the log and the account", () => {
    it("names the person as a person in the log, with the user ID and nothing else about them", async () => {
      const person = await signUp("logged");
      const response = await change(person, "POST", "/v1/lists", { name: `Logged ${run}` });
      expect(response.status).toBe(201);
      const entries = await logOf(person.accountId);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry.actorType).toBe("person");
        expect(entry.actorId).toBe(person.userId);
      }
      expect(JSON.stringify(entries)).not.toContain(person.cookie.split("=")[1] ?? "@@");
      expect(JSON.stringify(entries)).not.toContain("@example.org");
    });

    it("follows a role change at once, because the role is read on every call", async () => {
      const person = await signUp("role-change");
      const body = { name: "Example key", scopes: ["lists:read"] };
      const first = await change(person, "POST", "/v1/keys", body);
      expect(first.status).toBe(201);
      await setRole(person, "marketer");
      const second = await change(person, "POST", "/v1/keys", body);
      expect(second.status).toBe(403);
      expect(await codeOf(second)).toBe("missing_scope");
      expect(
        await db.select().from(apiKeys).where(eq(apiKeys.accountId, person.accountId)),
      ).toHaveLength(1);
    });

    it("never changes the data of another account: it answers 404 and changes nothing", async () => {
      const a = await signUp("tenant-a");
      const b = await signUp("tenant-b");
      const logged = (await logOf(a.accountId)).length;
      const made = await change(b, "POST", "/v1/lists", { name: `Theirs ${run}` });
      const theirs = ((await made.json()) as { id: string }).id;
      for (const [method, body] of [
        ["PATCH", { name: "Taken" }],
        ["DELETE", {}],
      ] as const) {
        const response = await change(a, method, `/v1/lists/${theirs}`, body);
        expect(response.status, method).toBe(404);
        expect(await codeOf(response), method).toBe("list_not_found");
      }
      const still = await db.select().from(lists).where(eq(lists.id, theirs));
      expect(still).toHaveLength(1);
      expect(still[0]?.name).toBe(`Theirs ${run}`);
      expect(await logOf(a.accountId)).toHaveLength(logged);
    });
  });

  describe("keys made by a person", () => {
    it("gives a developer no more than the scopes that the developer has", async () => {
      const person = await signUp("dev-keys");
      await setRole(person, "developer");
      const above = await change(person, "POST", "/v1/keys", {
        name: "Example key",
        scopes: ["broadcasts:send"],
      });
      expect(above.status).toBe(400);
      expect(await codeOf(above)).toBe("invalid_scopes");
      const allowed = await change(person, "POST", "/v1/keys", {
        name: "Example key",
        scopes: ["emails:send", "lists:read"],
      });
      expect(allowed.status).toBe(201);
    });

    it("shows the secret once, logs no secret, and names the person", async () => {
      const person = await signUp("owner-keys");
      const response = await change(person, "POST", "/v1/keys", {
        name: "Example key",
        scopes: ["lists:read"],
      });
      expect(response.status).toBe(201);
      const secret = ((await response.json()) as { secret?: string }).secret ?? "";
      expect(secret).toMatch(/^sk_/);
      const log = JSON.stringify(await logOf(person.accountId));
      expect(log).not.toContain(secret);
      const rows = await db.select().from(apiKeys).where(eq(apiKeys.accountId, person.accountId));
      expect(JSON.stringify(rows)).not.toContain(secret);
      const listed = await app.request("/v1/keys", { headers: { cookie: person.cookie } });
      expect(JSON.stringify(await listed.json())).not.toContain(secret);
    });
  });

  describe("the approval gate", () => {
    it("still holds a contact delete for a person to decide, and runs it only after", async () => {
      const person = await signUp("gate");
      const saved = await change(person, "POST", "/v1/contacts", {
        email: `gate-${run}@example.org`,
      });
      expect(saved.status).toBeLessThan(300);
      const contactId = ((await saved.json()) as { id: string }).id;

      const first = await change(person, "DELETE", `/v1/contacts/${contactId}`);
      expect(first.status).toBe(202);
      const approvalId = ((await first.json()) as { approval: { id: string } }).approval.id;
      // The contact is still there, and the request names the person who asked.
      expect(await db.select().from(contacts).where(eq(contacts.id, contactId))).toHaveLength(1);
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(request?.status).toBe("pending");
      expect(request?.requestedByType).toBe("person");
      expect(request?.requestedById).toBe(person.userId);

      // Asking again does not run it either.
      const again = await change(person, "DELETE", `/v1/contacts/${contactId}`);
      expect(again.status).toBe(202);
      expect(await db.select().from(contacts).where(eq(contacts.id, contactId))).toHaveLength(1);

      // A person decides, on the route for people. Then the same call runs.
      const approved = await change(person, "POST", `/v1/approvals/${approvalId}/approve`, {});
      expect(approved.status).toBe(200);
      const done = await change(person, "DELETE", `/v1/contacts/${contactId}`);
      expect(done.status).toBe(200);
      expect(await db.select().from(contacts).where(eq(contacts.id, contactId))).toEqual([]);
    });

    it("does not let a role without the scope even ask", async () => {
      const person = await signUp("gate-role");
      await setRole(person, "developer");
      const saved = await change(person, "POST", "/v1/contacts", {
        email: `gate-dev-${run}@example.org`,
      });
      const contactId = ((await saved.json()) as { id: string }).id;
      const response = await change(person, "DELETE", `/v1/contacts/${contactId}`);
      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("missing_scope");
      expect(
        await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.accountId, person.accountId)),
      ).toEqual([]);
    });
  });

  describe("one place reads the key header", () => {
    it("has one way to find the caller, so a route cannot skip the cookie rules or the key rules", () => {
      const source = readFileSync("apps/api/src/app.ts", "utf8");
      expect(source.match(/BEARER\.exec\(/g)).toHaveLength(1);
      expect(source.match(/deps\.authenticate\(/g)).toHaveLength(1);
      expect(source.match(/deps\.authenticatePerson\(/g)?.length).toBeGreaterThan(1);
    });
  });
});
