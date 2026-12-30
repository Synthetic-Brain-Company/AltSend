import type {
  AuthenticateResult,
  BroadcastPreview,
  BroadcastRead,
  KeyCaller,
  ListSummary,
  PreviewBroadcastResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The routes of D-116, with every other dependency left out: copy a broadcast, preview a
// broadcast, the lists of one contact, and the sender and list filters on the broadcast list.
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const CTC = `ctc_${"b".repeat(24)}`;
const SND = `snd_${"c".repeat(24)}`;
const LST = `lst_${"d".repeat(24)}`;
const KEY: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:write", "broadcasts:read", "contacts:read", "lists:read"],
};
const withScopes = (scopes: KeyCaller["scopes"]): KeyCaller => ({ ...KEY, scopes });

const COPY: BroadcastRead = {
  id: `bct_${"e".repeat(24)}`,
  name: "News (copy)",
  senderId: SND,
  subject: "News",
  listId: null,
  segmentId: null,
  scheduledFor: null,
  scheduleApproved: false,
  wordsDeleted: false,
  status: "draft",
  revision: 1,
  createdAt: new Date("2026-12-29T10:00:00Z"),
  updatedAt: new Date("2026-12-29T10:00:00Z"),
  bodyText: "Hello.",
  bodyHtml: null,
};
const PREVIEW: BroadcastPreview = {
  id: BCT,
  status: "draft",
  revision: 2,
  from: { name: "Example News", address: "news@example.com" },
  subject: "News",
  text: "Hello.",
  html: null,
  footer: { text: "--\nExample footer\n", html: null },
  senderDomainVerified: true,
  problems: [],
};
const LIST: ListSummary = {
  id: LST,
  name: "Customers",
  memberCount: 3,
  createdAt: new Date("2026-12-29T10:00:00Z"),
  updatedAt: new Date("2026-12-29T10:00:00Z"),
};

type Calls = { name: string; input: unknown }[];

function makeApp(options: { caller?: KeyCaller; deps?: Partial<Record<string, unknown>> } = {}) {
  const calls: Calls = [];
  const deps = {
    maxRequestBytes: 300,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? KEY }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    duplicateBroadcast: async (_caller: KeyCaller, input: unknown) => {
      calls.push({ name: "duplicate", input });
      return { ok: true, created: true, broadcast: COPY };
    },
    previewBroadcast: async (_caller: KeyCaller, input: unknown) => {
      calls.push({ name: "preview", input });
      return { ok: true, preview: PREVIEW } satisfies PreviewBroadcastResult;
    },
    listContactLists: async (_caller: KeyCaller, input: unknown) => {
      calls.push({ name: "lists", input });
      return { ok: true, lists: [LIST], nextCursor: null };
    },
    listBroadcasts: async (_caller: KeyCaller, input: unknown) => {
      calls.push({ name: "list", input });
      return { ok: true, broadcasts: [], nextCursor: null };
    },
    ...options.deps,
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (
    path: string,
    init: { method?: string; auth?: string | null; headers?: Record<string, string> } = {},
  ) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: {
        ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
        ...init.headers,
      },
    });
  return { calls, call };
}

describe("POST /v1/broadcasts/{id}/duplicate", () => {
  it("answers 201 with the new draft and created true, and passes the ID", async () => {
    const { calls, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/duplicate`, { method: "POST" });
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: COPY.id,
      name: "News (copy)",
      status: "draft",
      created: true,
    });
    expect(calls).toEqual([{ name: "duplicate", input: { broadcastId: BCT } }]);
  });

  it("answers 200 with created false for a repeat, and passes the Idempotency-Key", async () => {
    const { calls, call } = makeApp({
      deps: {
        duplicateBroadcast: async (_caller: KeyCaller, input: unknown) => {
          calls.push({ name: "duplicate", input });
          return { ok: true, created: false, broadcast: COPY };
        },
      },
    });
    const response = await call(`/v1/broadcasts/${BCT}/duplicate`, {
      method: "POST",
      headers: { "idempotency-key": "copy-1" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ created: false });
    expect(calls).toEqual([
      { name: "duplicate", input: { broadcastId: BCT, idempotencyKey: "copy-1" } },
    ]);
  });

  it("refuses an Idempotency-Key with a space, without a call to core", async () => {
    const { calls, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/duplicate`, {
      method: "POST",
      headers: { "idempotency-key": "has space" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", field: "Idempotency-Key" },
    });
    expect(calls).toEqual([]);
  });

  it("checks the key first, then the scope, then the ID", async () => {
    const { calls, call } = makeApp({ caller: withScopes(["broadcasts:read"]) });
    expect(
      (await call(`/v1/broadcasts/${BCT}/duplicate`, { method: "POST", auth: null })).status,
    ).toBe(401);
    for (const id of [BCT, "nope"]) {
      const response = await call(`/v1/broadcasts/${id}/duplicate`, { method: "POST" });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    }
    const { call: callWrite } = makeApp();
    for (const id of ["nope", "bct_short", `bct_${"a".repeat(25)}`]) {
      const response = await callWrite(`/v1/broadcasts/${id}/duplicate`, { method: "POST" });
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "broadcast_not_found" } });
    }
    expect(calls).toEqual([]);
  });

  it.each([
    ["broadcast_not_found", 404],
    ["key_limit_reached", 429],
    ["missing_scope", 403],
  ] as const)("answers %s from core with %i", async (code, status) => {
    const { call } = makeApp({
      deps: {
        duplicateBroadcast: async () => ({ ok: false, error: { code, message: "Message." } }),
      },
    });
    const response = await call(`/v1/broadcasts/${BCT}/duplicate`, { method: "POST" });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Message." } });
  });
});

describe("GET /v1/broadcasts/{id}/preview", () => {
  it("answers 200 with the preview as core made it", async () => {
    const { calls, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/preview`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PREVIEW);
    expect(calls).toEqual([{ name: "preview", input: { broadcastId: BCT } }]);
  });

  it("needs broadcasts:read before it looks at the ID, and answers 404 for an ID that cannot be ours", async () => {
    const writer = makeApp({ caller: withScopes(["broadcasts:write"]) });
    for (const id of [BCT, "nope"]) {
      const response = await writer.call(`/v1/broadcasts/${id}/preview`);
      expect(response.status).toBe(403);
    }
    const reader = makeApp();
    const response = await reader.call("/v1/broadcasts/nope/preview");
    expect(response.status).toBe(404);
    expect((await reader.call(`/v1/broadcasts/${BCT}/preview`, { auth: "Bearer x" })).status).toBe(
      401,
    );
    expect(writer.calls).toEqual([]);
    expect(reader.calls).toEqual([]);
  });

  it("answers 404 from core in the one error shape", async () => {
    const { call } = makeApp({
      deps: {
        previewBroadcast: async () => ({
          ok: false,
          error: { code: "broadcast_not_found", message: "No.", field: "id" },
        }),
      },
    });
    const response = await call(`/v1/broadcasts/${BCT}/preview`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "broadcast_not_found", message: "No.", field: "id" },
    });
  });

  it("is not a route for another method", async () => {
    const { calls, call } = makeApp();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await call(`/v1/broadcasts/${BCT}/preview`, { method });
      expect([404, 405], method).toContain(response.status);
    }
    expect(calls).toEqual([]);
  });
});

describe("GET /v1/contacts/{id}/lists", () => {
  it("answers 200 with data and nextCursor, and passes the page options", async () => {
    const { calls, call } = makeApp();
    const response = await call(`/v1/contacts/${CTC}/lists?limit=5&cursor=abc`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [
        { ...LIST, createdAt: "2026-12-29T10:00:00.000Z", updatedAt: "2026-12-29T10:00:00.000Z" },
      ],
      nextCursor: null,
    });
    expect(calls).toEqual([{ name: "lists", input: { contactId: CTC, limit: 5, cursor: "abc" } }]);
  });

  it("needs contacts:read and lists:read, each with its own message", async () => {
    const noLists = makeApp({ caller: withScopes(["contacts:read"]) });
    const a = await noLists.call(`/v1/contacts/${CTC}/lists`);
    expect(a.status).toBe(403);
    expect(JSON.stringify(await a.json())).toMatch(/lists:read/);
    const noContacts = makeApp({ caller: withScopes(["lists:read"]) });
    const b = await noContacts.call(`/v1/contacts/${CTC}/lists`);
    expect(b.status).toBe(403);
    expect(JSON.stringify(await b.json())).toMatch(/contacts:read/);
    expect(noLists.calls).toEqual([]);
    expect(noContacts.calls).toEqual([]);
  });

  it("answers 404 for an ID that cannot be a contact, and 400 for a bad query", async () => {
    const { calls, call } = makeApp();
    for (const id of ["nope", "ctc_short", `lst_${"a".repeat(24)}`]) {
      const response = await call(`/v1/contacts/${id}/lists`);
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: "contact_not_found", field: "id" },
      });
    }
    for (const query of ["limit=x", "extra=1", "limit=10000000"]) {
      const response = await call(`/v1/contacts/${CTC}/lists?${query}`);
      expect(response.status, query).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("answers 404 from core, and does not change the route for one contact", async () => {
    const { call } = makeApp({
      deps: {
        listContactLists: async () => ({
          ok: false,
          error: { code: "contact_not_found", message: "No.", field: "id" },
        }),
        getContact: async () => ({
          ok: true,
          contact: { id: CTC },
        }),
      },
    });
    expect((await call(`/v1/contacts/${CTC}/lists`)).status).toBe(404);
    expect((await call(`/v1/contacts/${CTC}`)).status).toBe(200);
  });
});

describe("GET /v1/broadcasts with the sender and list filters", () => {
  it("passes senderId and listId to core", async () => {
    const { calls, call } = makeApp();
    const response = await call(`/v1/broadcasts?senderId=${SND}&listId=${LST}&status=sent`);
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      { name: "list", input: { status: "sent", senderId: SND, listId: LST } },
    ]);
  });

  it("refuses a senderId or a listId of the wrong shape, and an ID of the other kind", async () => {
    const { calls, call } = makeApp();
    for (const query of [
      "senderId=nope",
      `senderId=${LST}`,
      "listId=nope",
      `listId=${SND}`,
      "senderId=",
    ]) {
      const response = await call(`/v1/broadcasts?${query}`);
      expect(response.status, query).toBe(400);
    }
    expect(calls).toEqual([]);
  });
});
