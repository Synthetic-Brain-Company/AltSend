import type { ApiKeyScope } from "@altsend/core";
import * as core from "@altsend/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type AppDeps, createApp, IDEMPOTENCY_KEY } from "./app.js";
import { type ContractRoute, ROUTES } from "./contract/routes.js";

// Holds the contract table (contract/routes.ts) to the real routes and to core (D-120).

const name = (route: ContractRoute) => `${route.method.toUpperCase()} ${route.path}`;
// A route for a signed-in person has a role and no scope, and core has no function behind it that
// takes a key. The tests that call core with a key skip it. The person routes have their own tests.
const KEY_ROUTES = ROUTES.filter((route) => route.roles === undefined);
const UUID = "0123456789abcdefABCDEF01";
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
  // /v1/team/members/{id} (D-149)
  team: "mem",
};

const BODIES: Record<string, unknown> = {
  "POST /v1/emails": { from: "a@example.com", to: "b@example.com", subject: "Hi", text: "Hi" },
  "POST /v1/emails/batch": {
    emails: [{ from: "a@example.com", to: "b@example.com", subject: "Hi", text: "Hi" }],
  },
  "POST /v1/contacts": { email: "a@example.com" },
  "POST /v1/approvals/{id}/approve": { note: "Looks fine." },
  "POST /v1/approvals/{id}/reject": { note: "Not now." },
  "POST /v1/team/members/{id}/role": { role: "marketer" },
  // The invite routes (D-153).
  "POST /v1/team/invites": { email: "a@example.com", role: "developer" },
  "POST /v1/invites/accept": { token: "a".repeat(43) },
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
  "POST /v1/contacts/unsubscribe": { contactIds: [`ctc_${UUID}`] },
  "POST /v1/suppressions": { email: "a@example.com" },
  "POST /v1/suppressions/import": { emails: ["a@example.com"] },
  "POST /v1/senders": { domainId: `dom_${UUID}`, fromEmail: "a@example.com", fromName: "A" },
  "PATCH /v1/senders/{id}": { fromName: "A" },
  "POST /v1/domains": { name: "example.com" },
  "POST /v1/keys": { name: "A", scopes: ["emails:read"] },
  "PATCH /v1/keys/{id}": { name: "A" },
  "POST /v1/keys/{id}/rotate": {},
  "POST /v1/broadcasts": { name: "A", senderId: `snd_${UUID}`, subject: "Hi", bodyText: "Hi" },
  "PATCH /v1/broadcasts/{id}": { name: "A" },
  "POST /v1/lists": { name: "A" },
  "PATCH /v1/lists/{id}": { name: "A" },
  "POST /v1/lists/{id}/contacts": { contactIds: [`ctc_${UUID}`] },
  "POST /v1/contacts/{id}/merge": { into: `ctc_${UUID}` },
};
const QUERIES: Record<string, string> = {
  "GET /v1/stats": "?since=2026-12-01T00:00:00Z&until=2026-12-02T00:00:00Z",
};

// The function of core behind each call of AppDeps. Most are the same name with "As".
const OTHER_NAMES: Record<string, string> = {
  send: "sendTransactionalAs",
  get: "getMessageAs",
  list: "listMessagesAs",
  createBroadcast: "createBroadcastDraftAs",
  updateBroadcast: "updateBroadcastDraftAs",
};
const coreName = (route: ContractRoute) => OTHER_NAMES[route.deps] ?? `${route.deps}As`;

const noDatabase = new Proxy(
  {},
  {
    get: () => {
      throw new Error("The test has no database.");
    },
  },
);

function caller(scopes: readonly string[]) {
  return async () =>
    ({
      ok: true,
      caller: { kind: "key", accountId: `acc_${UUID}`, keyId: `key_${UUID}`, scopes },
    }) as never;
}

async function call(route: ContractRoute, deps: Partial<AppDeps>, body = BODIES[name(route)]) {
  const app = createApp({ maxRequestBytes: 100_000, ...deps } as AppDeps);
  const kind = route.path.split("/")[2] ?? "";
  const path = route.path.replace(/\{(\w+)\}/g, (_, param) =>
    param === "contactId"
      ? `ctc_${UUID}`
      : route.path.startsWith("/v1/team/invites/")
        ? `inv_${UUID}` // /v1/team/invites/{id} (D-153)
        : `${PREFIX[kind]}_${UUID}`,
  );
  const response = await app.request(`${path}${QUERIES[name(route)] ?? ""}`, {
    method: route.method.toUpperCase(),
    headers: { authorization: "Bearer sk_test", "content-type": "application/json" },
    ...(route.body ? { body: JSON.stringify(body) } : {}),
  });
  const answer = (await response.json()) as { error?: { code: string } };
  return { status: response.status, answer, code: answer.error?.code };
}

// The route with the real core function behind it, and no database. A missing scope is refused
// before core needs the database, so this shows which scopes the route truly asks for.
async function refusal(route: ContractRoute, scopes: readonly ApiKeyScope[], body?: unknown) {
  const real = (core as unknown as Record<string, (...args: unknown[]) => unknown>)[
    coreName(route)
  ];
  expect(real, coreName(route)).toBeTypeOf("function");
  const deps = {
    authenticate: caller(scopes),
    [route.deps]: (who: unknown, input: object) =>
      real?.(noDatabase, who, { limit: null, ...input }, {}),
  } as Partial<AppDeps>;
  return (await call(route, deps, body)).code;
}

// A value that fits a JSON Schema, for the fake answers of core.
function sample(schema: z.core.JSONSchema.BaseSchema): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf) return sample(schema.anyOf[0] as z.core.JSONSchema.BaseSchema);
  if (Array.isArray(schema.type)) return sample({ ...schema, type: schema.type[0] ?? "null" });
  if (schema.type === "array") return [sample(schema.items as z.core.JSONSchema.BaseSchema)];
  if (schema.type === "integer" || schema.type === "number") return 1;
  if (schema.type === "boolean") return true;
  if (schema.type === "string") return schema.format ? "2026-12-01T00:00:00.000Z" : "x";
  const names = (schema.propertyNames as { enum?: string[] } | undefined)?.enum;
  if (names) {
    const value = sample(schema.additionalProperties as z.core.JSONSchema.BaseSchema);
    return Object.fromEntries(names.map((key) => [key, value]));
  }
  return Object.fromEntries(
    Object.entries(schema.properties ?? {}).map(([key, value]) => [
      key,
      sample(value as z.core.JSONSchema.BaseSchema),
    ]),
  );
}

// What core returns, so that the route answers with `body`.
type AnswerBody = {
  id?: unknown;
  data?: unknown;
  nextCursor?: unknown;
  created?: unknown;
  changed?: unknown;
  dnsRecords?: unknown;
  approval?: { id?: unknown; status?: unknown };
  [name: string]: unknown;
};

function coreResult(route: ContractRoute, status: number, body: AnswerBody): object {
  const { created, changed, dnsRecords, approval, ...rest } = body;
  const flags = { ...(created === undefined ? {} : { created: status === 201 }), changed };
  const id = body.id;
  const page = (key: string) => ({ [key]: body.data, nextCursor: body.nextCursor });
  const lists: Record<string, string> = {
    list: "messages",
    searchEvents: "events",
    listContacts: "contacts",
    listContactLists: "lists",
    listConsents: "consents",
    listSuppressions: "suppressions",
    listPauses: "pauses",
    listSenders: "senders",
    listDomains: "domains",
    readActivity: "entries",
    listKeys: "keys",
    listApprovals: "approvals",
    listBroadcasts: "broadcasts",
    listLists: "lists",
    listTemplates: "templates",
    listSegments: "segments",
    listListContacts: "contacts",
    listTeamMembers: "members",
    listInvites: "invites",
  };
  const key = lists[route.deps];
  if (key) return page(key);
  const one: Record<string, string> = {
    get: "message",
    getEvent: "event",
    getContact: "contact",
    getSuppression: "suppression",
    getPause: "pause",
    getSender: "sender",
    getDomain: "domain",
    getActivityEntry: "entry",
    getKey: "key",
    getApproval: "approval",
    getBroadcast: "broadcast",
    getBroadcastResults: "results",
    previewBroadcast: "preview",
    previewTemplate: "preview",
    getList: "list",
    getTemplate: "template",
    getSegment: "segment",
    countSegment: "count",
    getStats: "stats",
    getUsage: "usage",
    getAccount: "account",
    getLimits: "limits",
    getSending: "sending",
  };
  const single = one[route.deps];
  if (single) return { [single]: body };
  const made: Record<string, string> = {
    upsertContact: "contact",
    createSender: "sender",
    renameSender: "sender",
    createBroadcast: "broadcast",
    updateBroadcast: "broadcast",
    discardBroadcast: "broadcast",
    pullBackSendTime: "broadcast",
    duplicateBroadcast: "broadcast",
    createList: "list",
    renameList: "list",
    revokeKey: "key",
    pauseKey: "key",
    changeKey: "key",
    changeContactDetails: "contact",
    createTemplate: "template",
    updateTemplate: "template",
    createSegment: "segment",
    updateSegment: "segment",
    liftPause: "pause",
  };
  const thing = made[route.deps];
  if (thing) return { ...flags, [thing]: rest };
  const gone: Record<string, string> = {
    deleteContact: "contactId",
    deleteList: "listId",
    deleteSender: "senderId",
    deleteTemplate: "templateId",
    deleteSegment: "segmentId",
  };
  const goneId = gone[route.deps];
  if (goneId) {
    return status === 200
      ? { outcome: "deleted", [goneId]: id }
      : { outcome: "approval_pending", [goneId]: id, approvalId: approval?.id };
  }
  switch (route.deps) {
    case "send":
      // A batch has no ID of its own: each email in it gets one.
      return { messageId: id ?? "x", contactId: "x", duplicate: body.duplicate ?? false };
    case "getStreams":
      return { streams: body.data };
    case "inviteMember":
      // The door gets the invite and whether it was there already (D-153).
      return { invite: rest, duplicate: status !== 201 };
    case "addDomain":
    case "verifyDomain":
      return { ...flags, domain: rest, dnsRecords };
    case "removeDomain":
      return status === 200
        ? { outcome: "removed", changed, domain: rest }
        : { outcome: "approval_pending", approvalId: approval?.id, domain: rest };
    case "importContacts":
      return status === 200
        ? { ...body, outcome: "imported" }
        : { outcome: "approval_pending", total: body.total, approvalId: approval?.id };
    case "blockAddress":
    case "unsubscribeContact":
      return { suppression: body, created: status === 201 };
    case "createKey":
      return { key: body };
    case "requestBroadcastSend":
      return {
        broadcast: { id, revision: body.revision, status: body.status },
        recipients: body.recipients,
        approvalId: approval?.id,
        approvalStatus: approval?.status,
      };
    case "mergeContacts":
      return status === 200
        ? {
            outcome: "merged",
            contactId: id,
            intoId: body.into,
            listsMoved: body.listsMoved,
            detailsFilled: body.detailsFilled,
          }
        : {
            outcome: "approval_pending",
            contactId: id,
            intoId: body.into,
            approvalId: approval?.id,
          };
    case "scheduleBroadcast":
      return { ...body, broadcastId: id, changed: status === 202 };
    case "sendBroadcast":
    case "cancelBroadcast":
      return { ...body, broadcastId: id, messageIds: ["x"] };
    default:
      // The answer of core has the same names as the answer of the route.
      return body;
  }
}

describe("the contract table", () => {
  it("has every route of the app, and no other", () => {
    const real = createApp({ maxRequestBytes: 1 } as AppDeps)
      .routes.filter((route) => route.method !== "ALL")
      .map((route) => `${route.method} ${route.path.replace(/:(\w+)/g, "{$1}")}`);
    expect([...new Set(real)].sort()).toEqual(ROUTES.map(name).sort());
  });

  it.each(KEY_ROUTES.map((route) => [name(route), route] as const))(
    "%s asks for exactly the scopes that the table says",
    async (_, route) => {
      const all = core.API_KEY_SCOPES;
      // With only the listed scopes, the key gets past the scope check.
      expect(await refusal(route, route.scopes)).not.toBe("missing_scope");
      // Without any one of them, it does not.
      for (const scope of route.scopes) {
        const without = all.filter((other) => other !== scope);
        expect(await refusal(route, without), `without ${scope}`).toBe("missing_scope");
      }
      for (const more of route.moreScopes ?? []) {
        const without = all.filter((other) => other !== more.scope);
        expect(await refusal(route, without, more.body), more.scope).toBe("missing_scope");
      }
    },
  );

  it.each(KEY_ROUTES.map((route) => [name(route), route] as const))(
    "%s answers as the table says",
    async (_, route) => {
      for (const answer of route.answers) {
        const body = sample(
          z.toJSONSchema(answer.body) as z.core.JSONSchema.BaseSchema,
        ) as AnswerBody;
        const deps = {
          authenticate: caller(core.API_KEY_SCOPES),
          [route.deps]: async () => ({ ok: true, ...coreResult(route, answer.status, body) }),
          enqueue: async () => {},
          enqueueMarketing: async () => {},
        } as Partial<AppDeps>;
        const got = await call(route, deps);
        expect(got.status, JSON.stringify(got.answer)).toBe(answer.status);
        expect(() => answer.body.parse(got.answer)).not.toThrow();
      }
    },
  );

  // A key with a daily limit is stopped by the routes that core counts, and by no other.
  it.each(KEY_ROUTES.map((route) => [name(route), route] as const))(
    "%s counts against the daily limit as the table says",
    (_, route) => {
      const source = String((core as unknown as Record<string, unknown>)[coreName(route)]);
      // A rotation is stopped by the call that makes the new key.
      const counted = source.includes("checkWriteLimit") || route.deps === "rotateKey";
      expect(counted).toBe(route.dailyLimit === true);
    },
  );

  // A person route (D-139) has roles and no scopes. A key never opens it.
  const PERSON_ROUTES = ROUTES.filter((route) => route.roles !== undefined);

  it("has at least one person route, and each has roles and no scope", () => {
    expect(PERSON_ROUTES.length).toBeGreaterThan(0);
    for (const route of PERSON_ROUTES) {
      expect(route.scopes, name(route)).toEqual([]);
      expect(route.moreScopes, name(route)).toBeUndefined();
      expect(route.roles?.length, name(route)).toBeGreaterThan(0);
      expect(route.dailyLimit, name(route)).toBeUndefined();
    }
  });

  it.each(PERSON_ROUTES.map((route) => [name(route), route] as const))(
    "%s answers a signed-in person as the table says, and refuses a key",
    async (_, route) => {
      for (const answer of route.answers) {
        const body = sample(
          z.toJSONSchema(answer.body) as z.core.JSONSchema.BaseSchema,
        ) as AnswerBody;
        const person = {
          kind: "person" as const,
          accountId: String(body.accountId ?? `acc_${UUID}`),
          userId: String(body.userId ?? `usr_${UUID}`),
          role: "owner" as const,
        };
        const deps = {
          authenticate: async () => {
            throw new Error("A person route must not look for a key.");
          },
          authenticatePerson: async () => ({
            ok: true,
            person,
            user: {
              id: person.userId,
              name: String(body.name ?? "x"),
              email: String(body.email ?? "x"),
            },
          }),
          // The list of accounts that GET /v1/me adds (D-153).
          listMyAccounts: async () => body.accounts ?? [],
          // The core function behind a route other than GET /v1/me.
          ...(route.deps === "authenticatePerson"
            ? {}
            : {
                [route.deps]: async () => ({
                  ok: true,
                  ...coreResult(route, answer.status, body),
                }),
              }),
        } as unknown as Partial<AppDeps>;
        const got = await call(route, deps);
        expect(got.status, JSON.stringify(got.answer)).toBe(answer.status);
        expect(() => answer.body.parse(got.answer)).not.toThrow();
      }
      const refused = await call(route, {
        authenticatePerson: async () => ({
          ok: false,
          error: { code: "not_signed_in", message: "Sign in." },
        }),
      } as unknown as Partial<AppDeps>);
      expect(refused.status).toBe(401);
      expect(refused.code).toBe("not_signed_in");
    },
  );

  it("states the true length of an Idempotency-Key", () => {
    expect(IDEMPOTENCY_KEY.test("a".repeat(255))).toBe(true);
    expect(IDEMPOTENCY_KEY.test("a".repeat(256))).toBe(false);
  });
});
