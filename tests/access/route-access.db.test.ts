import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../../apps/api/src/app.ts";
import { type ContractRoute, ROUTES } from "../../apps/api/src/contract/routes.ts";
import * as core from "../../packages/core/src/index.ts";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  inArray,
  lists,
  members,
  messages,
  segments,
  senderIdentities,
  streamPauses,
  suppressions,
  templates,
  user,
} from "../../packages/db/src/index.ts";

// Who may do what, for every public route (D-138, CLAUDE.md rules 2 and 8 and "Tenant isolation").
// The tests go through the real app, with real keys, real core functions and a real Postgres. The
// list of routes is the contract table, which another test holds to the routes that exist.
//
// 1. A call with no key, a bad key, an unknown key or a revoked key gets 401.
// 2. A key that lacks one needed scope gets 403, and the refused call leaves no trace.
// 3. A key with exactly the needed scopes gets past the scope check.
// 4. The resource of another account gets 404 and the same answer as a resource that does not exist.
//
// Needs a migrated database: set DATABASE_URL (see `pnpm test:db`).
// biome-ignore lint/suspicious/noUndeclaredEnvVars: the test database address, as in the other db tests.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Scope = core.ApiKeyScope;
const ALL_SCOPES: readonly Scope[] = core.API_KEY_SCOPES;
const name = (route: ContractRoute) => `${route.method.toUpperCase()} ${route.path}`;
// A route for a signed-in person (D-139) has roles and no scope. It has its own tests in
// `person-access.db.test.ts`. Every route that a key can call stays in the loop below.
const KEY_ROUTES = ROUTES.filter((route) => route.roles === undefined);

// The function of core behind each call of AppDeps. Most are the same name with "As".
const OTHER_NAMES: Record<string, string> = {
  send: "sendTransactionalAs",
  get: "getMessageAs",
  list: "listMessagesAs",
  createBroadcast: "createBroadcastDraftAs",
  updateBroadcast: "updateBroadcastDraftAs",
};
const coreName = (route: ContractRoute) => OTHER_NAMES[route.deps] ?? `${route.deps}As`;

describe("who may do what, on every route", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const accountIds: string[] = [];
  const keyCache = new Map<string, string>();

  async function makeAccount(label: string) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Access ${label} ${run}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  // A key with exactly these scopes. The same set in the same account gives the same key.
  async function keyWith(accountId: string, scopes: readonly Scope[]): Promise<string> {
    const label = `${accountId}:${[...scopes].sort().join(",")}`;
    const known = keyCache.get(label);
    if (known) return known;
    const made = await core.createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes: [...scopes],
    });
    if (!made.ok) throw new Error("Setup failed.");
    keyCache.set(label, made.key.secret);
    return made.key.secret;
  }

  // The route with the real core function behind it.
  function appFor(route: ContractRoute) {
    const real = (core as unknown as Record<string, (...args: unknown[]) => unknown>)[
      coreName(route)
    ];
    expect(real, coreName(route)).toBeTypeOf("function");
    return createApp({
      maxRequestBytes: 100_000,
      authenticate: (secret: string) => core.authenticateApiKey(db, secret),
      [route.deps]: (who: unknown, input: object) => real?.(db, who, { limit: null, ...input }, {}),
    } as unknown as AppDeps);
  }

  async function call(
    route: ContractRoute,
    secret: string | null,
    ids: { id: string; contactId: string },
    body: unknown = bodyOf(route),
  ) {
    const path = route.path.replace("{id}", ids.id).replace("{contactId}", ids.contactId);
    const response = await appFor(route).request(`${path}${QUERIES[name(route)] ?? ""}`, {
      method: route.method.toUpperCase(),
      headers: {
        ...(secret === null ? {} : { authorization: `Bearer ${secret}` }),
        "content-type": "application/json",
      },
      ...(route.body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let error: { code?: string } | undefined;
    try {
      error = (JSON.parse(text) as { error?: { code?: string } }).error;
    } catch {
      error = undefined;
    }
    return { status: response.status, code: error?.code, text };
  }

  // The things that account B owns, one of each kind that has an ID in a route.
  const theirs: Record<string, string> = {};
  let accountA = "";
  let accountB = "";
  let contactOfA = "";
  let contactOfB = "";

  async function setupAccounts() {
    accountA = await makeAccount("A");
    accountB = await makeAccount("B");
    const [domain] = await db
      .insert(domains)
      .values({ accountId: accountB, name: `b-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: accountB,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: accountB, email: `b-${run}@example.org` })
      .returning();
    const [mine] = await db
      .insert(contacts)
      .values({ accountId: accountA, email: `a-${run}@example.org` })
      .returning();
    if (!sender || !contact || !mine) throw new Error("Setup failed.");
    contactOfB = contact.id;
    contactOfA = mine.id;
    const [suppression] = await db
      .insert(suppressions)
      .values({ accountId: accountB, email: `blocked-${run}@example.org`, reason: "manual" })
      .returning();
    const [message] = await db
      .insert(messages)
      .values({
        accountId: accountB,
        domainId: domain.id,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: `news@${domain.name}`,
        subject: "Example subject",
        status: "queued",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    const [event] = await db
      .insert(emailEvents)
      .values({
        accountId: accountB,
        messageId: message.id,
        type: "delivered",
        sourceEventId: `access-${run}`,
        occurredAt: new Date(),
      })
      .returning();
    const [pause] = await db
      .insert(streamPauses)
      .values({ accountId: accountB, stream: "marketing", reason: "bounce_rate" })
      .returning();
    const [list] = await db
      .insert(lists)
      .values({ accountId: accountB, name: `Example list ${run}` })
      .returning();
    const [segment] = await db
      .insert(segments)
      .values({ accountId: accountB, name: `Example segment ${run}`, rule: { conditions: [] } })
      .returning();
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId: accountB,
        name: `Example broadcast ${run}`,
        senderId: sender.id,
        subject: "Example subject",
        bodyText: "Example words",
      })
      .returning();
    const [template] = await db
      .insert(templates)
      .values({
        accountId: accountB,
        name: `Example template ${run}`,
        subject: "Example subject",
        bodyText: "Example words",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    const [approval] = await db
      .insert(approvalRequests)
      .values({
        accountId: accountB,
        kind: "broadcast_send",
        subjectType: "broadcast",
        subjectId: broadcast.id,
        summary: "Example summary",
        requestedByType: "key",
      })
      .returning();
    const [entry] = await db
      .insert(activityLogEntries)
      .values({ accountId: accountB, actorType: "system", action: "example.happened" })
      .returning();
    const key = await core.createApiKey(db, {
      accountId: accountB,
      actor: { type: "system" },
      name: "Example key of B",
      scopes: ["emails:read"],
    });
    if (!key.ok) throw new Error("Setup failed.");
    // A person of B with a place in B (D-149). The team routes are for a person only, so no key
    // route uses this kind. It is set up so that this list of kinds stays complete. The routes
    // are tested in person-access.db.test.ts.
    const [teammate] = await db
      .insert(user)
      .values({ name: "Example teammate of B", email: `teammate-${run}@example.org` })
      .returning();
    if (!teammate) throw new Error("Setup failed.");
    const [teamMember] = await db
      .insert(members)
      .values({ accountId: accountB, userId: teammate.id, role: "developer" })
      .returning();
    const made = {
      emails: message.id,
      events: event?.id,
      contacts: contact.id,
      suppressions: suppression?.id,
      streams: pause?.id,
      senders: sender.id,
      domains: domain.id,
      activity: entry?.id,
      keys: key.key.id,
      approvals: approval?.id,
      broadcasts: broadcast.id,
      lists: list?.id,
      templates: template?.id,
      segments: segment?.id,
      team: teamMember?.id,
    };
    for (const [kind, id] of Object.entries(made)) {
      if (!id) throw new Error(`Setup failed for ${kind}.`);
      theirs[kind] = id;
    }
  }

  const PREFIX: Record<string, string> = {
    emails: "msg",
    events: "evt",
    contacts: "ctc",
    suppressions: "sup",
    streams: "pau",
    senders: "snd",
    domains: "dom",
    activity: "act",
    keys: "key",
    approvals: "apr",
    broadcasts: "bct",
    lists: "lst",
    templates: "tpl",
    segments: "seg",
    team: "mem",
  };
  const kindOf = (route: ContractRoute) => route.path.split("/")[2] ?? "";
  const absent = (route: ContractRoute) => `${PREFIX[kindOf(route)]}_${"z".repeat(24)}`;
  const hasId = (route: ContractRoute) => route.path.includes("{id}");

  // A request body that passes the checks of the route, so the call reaches core.
  const QUERIES: Record<string, string> = {
    "GET /v1/stats": "?since=2026-12-01T00:00:00Z&until=2026-12-02T00:00:00Z",
  };
  function bodyOf(route: ContractRoute): unknown {
    const fixed: Record<string, unknown> = {
      "POST /v1/emails": { from: "a@example.com", to: "b@example.com", subject: "Hi", text: "Hi" },
      "POST /v1/emails/batch": {
        emails: [{ from: "a@example.com", to: "b@example.com", subject: "Hi", text: "Hi" }],
      },
      "POST /v1/contacts": { email: "a@example.com" },
      "PATCH /v1/contacts/{id}": { firstName: "A" },
      "POST /v1/segments": {
        name: "Pro users",
        rule: { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }] },
      },
      "PATCH /v1/segments/{id}": { name: "Pro users" },
      "POST /v1/templates": { name: "Welcome", subject: "Hi", bodyText: "Hello" },
      "PATCH /v1/templates/{id}": { name: "Welcome" },
      "POST /v1/templates/{id}/preview": { values: { firstName: "Asha" } },
      "POST /v1/contacts/import": { contacts: [{ email: "a@example.com" }] },
      "POST /v1/contacts/unsubscribe": { contactIds: [contactOfA] },
      "POST /v1/suppressions": { email: "a@example.com" },
      "POST /v1/suppressions/import": { emails: ["a@example.com"] },
      "POST /v1/senders": {
        domainId: `dom_${"z".repeat(24)}`,
        fromEmail: "a@example.com",
        fromName: "A",
      },
      "PATCH /v1/senders/{id}": { fromName: "A" },
      "POST /v1/domains": { name: "example.com" },
      "POST /v1/keys": { name: "A", scopes: ["emails:read"] },
      "PATCH /v1/keys/{id}": { name: "A" },
      "POST /v1/keys/{id}/rotate": {},
      "POST /v1/broadcasts": {
        name: "A",
        senderId: `snd_${"z".repeat(24)}`,
        subject: "Hi",
        bodyText: "Hi",
      },
      "PATCH /v1/broadcasts/{id}": { name: "A" },
      "POST /v1/lists": { name: "A" },
      "PATCH /v1/lists/{id}": { name: "A" },
      "POST /v1/lists/{id}/contacts": { contactIds: [contactOfA] },
      "POST /v1/contacts/{id}/merge": { into: contactOfA },
    };
    return fixed[name(route)] ?? {};
  }

  const logCount = async (accountId: string) =>
    (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId)))
      .length;

  // Every row that account B owns, as text. The sweeps below must not change any of it.
  async function snapshotOfB(): Promise<string> {
    const rows = await Promise.all([
      db.select().from(contacts).where(eq(contacts.accountId, accountB)),
      db.select().from(suppressions).where(eq(suppressions.accountId, accountB)),
      // Not the time of a lift: an old test in packages/core lifts the marketing pauses of every
      // account, and the tests share one database.
      db
        .select({
          id: streamPauses.id,
          stream: streamPauses.stream,
          reason: streamPauses.reason,
        })
        .from(streamPauses)
        .where(eq(streamPauses.accountId, accountB)),
      db.select().from(lists).where(eq(lists.accountId, accountB)),
      db.select().from(segments).where(eq(segments.accountId, accountB)),
      db.select().from(broadcasts).where(eq(broadcasts.accountId, accountB)),
      db.select().from(templates).where(eq(templates.accountId, accountB)),
      db.select().from(approvalRequests).where(eq(approvalRequests.accountId, accountB)),
      db.select().from(senderIdentities).where(eq(senderIdentities.accountId, accountB)),
      db.select().from(domains).where(eq(domains.accountId, accountB)),
      db.select().from(apiKeys).where(eq(apiKeys.accountId, accountB)),
      db.select().from(messages).where(eq(messages.accountId, accountB)),
      db.select().from(emailEvents).where(eq(emailEvents.accountId, accountB)),
      db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountB)),
    ]);
    return JSON.stringify(rows);
  }
  let snapshotBefore = "";

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(emailEvents).where(inArray(emailEvents.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(templates).where(inArray(templates.accountId, accountIds));
      await db.delete(segments).where(inArray(segments.accountId, accountIds));
      await db.delete(lists).where(inArray(lists.accountId, accountIds));
      await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
      await db.delete(streamPauses).where(inArray(streamPauses.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(members).where(inArray(members.accountId, accountIds));
      await db.delete(user).where(eq(user.email, `teammate-${run}@example.org`));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  beforeAll(async () => {
    await setupAccounts();
    snapshotBefore = await snapshotOfB();
  }, 60_000);

  it("sets up one resource of account B for every kind that a route has an ID for", () => {
    expect(Object.keys(theirs).sort()).toEqual(Object.keys(PREFIX).sort());
  });

  it("has a route for every kind of resource that the tests set up", () => {
    const kinds = new Set(ROUTES.filter(hasId).map(kindOf));
    expect([...kinds].sort()).toEqual(Object.keys(PREFIX).sort());
  });

  describe.each(KEY_ROUTES.map((route) => [name(route), route] as const))("%s", (_name, route) => {
    const ids = () => ({
      id: hasId(route) ? absent(route) : "unused",
      contactId: contactOfA,
    });

    it("answers 401 invalid_key with no key, a bad key, an unknown key and a revoked key", async () => {
      const revoked = await core.createApiKey(db, {
        accountId: accountA,
        actor: { type: "system" },
        name: "Example revoked key",
        scopes: [...route.scopes],
      });
      if (!revoked.ok) throw new Error("Setup failed.");
      await core.revokeApiKey(db, {
        accountId: accountA,
        actor: { type: "system" },
        keyId: revoked.key.id,
      });
      const secrets: (string | null)[] = [
        null,
        "not-a-key",
        `sk_${"B".repeat(43)}`,
        revoked.key.secret,
      ];
      const before = await logCount(accountA);
      for (const secret of secrets) {
        const result = await call(route, secret, ids());
        expect(result.status, String(secret)).toBe(401);
        expect(result.code).toBe("invalid_key");
      }
      expect(await logCount(accountA)).toBe(before);
    });

    it("answers 403 missing_scope when one needed scope is missing, and leaves no trace", async () => {
      const needed = [...route.scopes, ...(route.moreScopes ?? []).map((more) => more.scope)];
      expect(needed.length).toBeGreaterThan(0);
      // Making a key is logged, so the keys are made before the log is counted.
      const keys = await Promise.all(
        needed.map(async (scope) => ({
          scope,
          secret: await keyWith(
            accountA,
            ALL_SCOPES.filter((other) => other !== scope),
          ),
        })),
      );
      const before = await logCount(accountA);
      for (const { scope, secret } of keys) {
        const extra = (route.moreScopes ?? []).find((more) => more.scope === scope);
        const result = await call(route, secret, ids(), extra ? extra.body : undefined);
        expect(result.status, `without ${scope}`).toBe(403);
        expect(result.code, `without ${scope}`).toBe("missing_scope");
      }
      expect(await logCount(accountA)).toBe(before);
    });

    it("answers 403 missing_scope to a key that has only a scope that the route does not need", async () => {
      const needed = [...route.scopes, ...(route.moreScopes ?? []).map((more) => more.scope)];
      const other = ALL_SCOPES.find((scope) => !needed.includes(scope));
      if (!other) throw new Error("Every scope is needed by this route.");
      const secret = await keyWith(accountA, [other]);
      const result = await call(route, secret, ids());
      expect(result.status).toBe(403);
      expect(result.code).toBe("missing_scope");
    });

    it("lets a key with exactly the needed scopes get past the scope check", async () => {
      const secret = await keyWith(accountA, route.scopes);
      const result = await call(route, secret, ids());
      expect(result.code).not.toBe("missing_scope");
      expect(result.code).not.toBe("invalid_key");
      expect(result.status).not.toBe(401);
      expect(result.status).not.toBe(403);
    });

    if (route.path.includes("{id}")) {
      it("answers 404 for a resource of another account, the same as for one that is not there", async () => {
        const secret = await keyWith(accountA, route.scopes);
        const theirId = theirs[kindOf(route)] ?? "";
        const mine = absent(route);
        const foreign = await call(route, secret, { id: theirId, contactId: contactOfA });
        const missing = await call(route, secret, { id: mine, contactId: contactOfA });
        expect(foreign.status, foreign.text).toBe(404);
        expect(foreign.status).not.toBe(403);
        // The same words, with the ID taken out, so a key cannot find out that an ID exists.
        expect(foreign.text.replaceAll(theirId, "ID")).toBe(missing.text.replaceAll(mine, "ID"));
      });
    }
  });

  it("changed nothing that account B owns, and wrote nothing to its log", async () => {
    expect(await snapshotOfB()).toBe(snapshotBefore);
  });

  it("never gives account A the contact of account B in a list route", async () => {
    const route = ROUTES.find((r) => name(r) === "POST /v1/lists/{id}/contacts");
    if (!route) throw new Error("The route is missing.");
    const secret = await keyWith(accountA, route.scopes);
    const [mine] = await db
      .insert(lists)
      .values({ accountId: accountA, name: `Example own list ${run}` })
      .returning();
    if (!mine) throw new Error("Setup failed.");
    const result = await call(
      route,
      secret,
      { id: mine.id, contactId: contactOfA },
      { contactIds: [contactOfB] },
    );
    expect(result.status, result.text).toBeGreaterThanOrEqual(400);
    expect(result.status).not.toBe(403);
    expect(result.text).not.toContain(contactOfB);
  });
});
