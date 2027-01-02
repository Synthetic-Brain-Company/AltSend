import type {
  AuthenticateResult,
  BroadcastRead,
  BroadcastSummary,
  ChangeBroadcastResult,
  CreateBroadcastDraftInput,
  CreateBroadcastDraftResult,
  GetBroadcastResult,
  KeyCaller,
  ListBroadcastsInput,
  ListBroadcastsResult,
  RequestBroadcastSendResult,
  UpdateBroadcastDraftInput,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The broadcast draft routes, with every dependency faked (D-101).
const SECRET = `sk_${"A".repeat(43)}`;
const ID = "bct_abcdefghijklmnopqrstuvwx";
const SENDER = "snd_abcdefghijklmnopqrstuvwx";
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:write", "broadcasts:read"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["broadcasts:read"] };
const WRITE_ONLY: KeyCaller = { ...WRITER, scopes: ["broadcasts:write"] };
const MISSING_WRITE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot change broadcasts. Use a key with the broadcasts:write scope.",
  },
};
const MISSING_READ = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read broadcasts. Use a key with the broadcasts:read scope.",
  },
};
const NOT_FOUND = {
  error: {
    code: "broadcast_not_found" as const,
    message: "No broadcast with this ID. Check the ID and try again.",
    field: "id",
  },
};

const summary: BroadcastSummary = {
  id: ID,
  name: "December news",
  senderId: SENDER,
  subject: "What is new",
  listId: null,
  segmentId: null,
  scheduledFor: null,
  scheduleApproved: false,
  wordsDeleted: false,
  status: "draft",
  revision: 1,
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
  updatedAt: new Date("2026-12-22T09:00:09.000Z"),
};
const full: BroadcastRead = { ...summary, bodyText: "Hello.", bodyHtml: null };
const fullJson = {
  ...full,
  createdAt: "2026-12-22T09:00:09.000Z",
  updatedAt: "2026-12-22T09:00:09.000Z",
};
const summaryJson = {
  ...summary,
  createdAt: "2026-12-22T09:00:09.000Z",
  updatedAt: "2026-12-22T09:00:09.000Z",
};

type Fakes = {
  deps: AppDeps;
  created: CreateBroadcastDraftInput[];
  lists: ListBroadcastsInput[];
  gets: string[];
  updated: UpdateBroadcastDraftInput[];
  discarded: string[];
  requested: string[];
  callers: KeyCaller[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    authenticate?: AppDeps["authenticate"];
    createBroadcast?: AppDeps["createBroadcast"];
    listBroadcasts?: AppDeps["listBroadcasts"];
    getBroadcast?: AppDeps["getBroadcast"];
    updateBroadcast?: AppDeps["updateBroadcast"];
    discardBroadcast?: AppDeps["discardBroadcast"];
    requestBroadcastSend?: AppDeps["requestBroadcastSend"];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    created: [],
    lists: [],
    gets: [],
    updated: [],
    discarded: [],
    requested: [],
    callers: [],
  };
  const caller = options.caller ?? WRITER;
  const never = (what: string) => async () => {
    throw new Error(`The broadcast routes must not ${what}.`);
  };
  fakes.deps = {
    maxRequestBytes: 400,
    authenticate:
      options.authenticate ??
      (async (secret): Promise<AuthenticateResult> =>
        secret === SECRET
          ? { ok: true, caller }
          : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } }),
    send: never("send"),
    enqueue: never("queue"),
    upsertContact: never("write contacts"),
    changeContactDetails: never("change a contact"),
    createTemplate: never("use templates"),
    listTemplates: never("use templates"),
    getTemplate: never("use templates"),
    previewTemplate: never("use templates"),
    authenticatePerson: never("use templates"),
    approveApproval: never("use templates"),
    rejectApproval: never("use templates"),
    liftPause: never("use templates"),
    listTeamMembers: never("use team"),
    changeMemberRole: never("use team"),
    removeMember: never("use team"),
    inviteMember: never("use invites"),
    listInvites: never("use invites"),
    revokeInvite: never("use invites"),
    acceptInvite: never("use invites"),
    listMyAccounts: never("use invites"),
    updateTemplate: never("use templates"),
    createSegment: never("use segments"),
    listSegments: never("use segments"),
    getSegment: never("use segments"),
    updateSegment: never("use segments"),
    scheduleBroadcast: never("schedule a broadcast"),
    getAccount: never("read the account"),
    getLimits: never("read the limits"),
    getSending: never("read the sending status"),
    countSegment: never("use segments"),
    importContacts: never("import contacts"),
    deleteContact: never("delete a contact"),
    createList: never("make a list"),
    listLists: never("list lists"),
    getList: never("read a list"),
    renameList: never("rename a list"),
    deleteList: never("delete a list"),
    deleteTemplate: never("delete a template"),
    deleteSegment: never("delete a segment"),
    mergeContacts: never("merge contacts"),
    pullBackSendTime: never("pull back a send time"),
    addListContacts: never("add contacts to a list"),
    removeListContact: never("remove a contact from a list"),
    listListContacts: never("list the contacts of a list"),
    getUsage: never("read usage"),
    sendBroadcast: never("send a broadcast"),
    enqueueMarketing: never("queue marketing mail"),
    getBroadcastResults: never("read broadcast results"),
    blockAddress: never("block an address"),
    unsubscribeContact: never("unsubscribe a contact"),
    blockAddresses: never("block addresses"),
    unsubscribeContacts: never("unsubscribe contacts"),
    createSender: never("make a sender"),
    renameSender: never("rename a sender"),
    deleteSender: never("remove a sender"),
    withdrawApproval: never("withdraw an approval"),
    cancelBroadcast: never("cancel a broadcast"),
    duplicateBroadcast: never("duplicateBroadcast"),
    previewBroadcast: never("previewBroadcast"),
    listContactLists: never("listContactLists"),
    get: never("read an email"),
    list: never("list emails"),
    listContacts: never("list contacts"),
    getContact: never("read a contact"),
    searchEvents: never("search events"),
    listDomains: never("list domains"),
    getDomain: never("read a domain"),
    getStats: never("read stats"),
    getSender: never("read a sender"),
    getSuppression: never("read a suppression"),
    getPause: never("read a pause"),
    getEvent: never("read an event"),
    getActivityEntry: never("read an activity entry"),
    getKey: never("read a key"),
    getStreams: never("read streams"),
    listSuppressions: never("list suppressions"),
    listSenders: never("list senders"),
    readActivity: never("read the activity log"),
    listKeys: never("list keys"),
    listApprovals: never("list approvals"),
    getApproval: never("read an approval"),
    listConsents: never("list consents"),
    listPauses: never("list pauses"),
    addDomain: never("add a domain"),
    verifyDomain: never("verify a domain"),
    removeDomain: never("remove a domain"),
    getDomainRecords: never("read domain records"),
    createKey: never("make a key"),
    revokeKey: never("revoke a key"),
    pauseKey: never("pause a key"),
    rotateKey: never("rotateKey"),
    changeKey: never("changeKey"),
    createBroadcast:
      options.createBroadcast ??
      (async (who, input): Promise<CreateBroadcastDraftResult> => {
        fakes.callers.push(who);
        fakes.created.push(input);
        return { ok: true, created: true, broadcast: full };
      }),
    listBroadcasts:
      options.listBroadcasts ??
      (async (who, input): Promise<ListBroadcastsResult> => {
        fakes.callers.push(who);
        fakes.lists.push(input);
        return { ok: true, broadcasts: [summary], nextCursor: "next" };
      }),
    getBroadcast:
      options.getBroadcast ??
      (async (who, input): Promise<GetBroadcastResult> => {
        fakes.callers.push(who);
        fakes.gets.push(input.broadcastId);
        return { ok: true, broadcast: full };
      }),
    updateBroadcast:
      options.updateBroadcast ??
      (async (who, input): Promise<ChangeBroadcastResult> => {
        fakes.callers.push(who);
        fakes.updated.push(input);
        return { ok: true, changed: true, broadcast: { ...full, revision: 2 } };
      }),
    discardBroadcast:
      options.discardBroadcast ??
      (async (who, input): Promise<ChangeBroadcastResult> => {
        fakes.callers.push(who);
        fakes.discarded.push(input.broadcastId);
        return { ok: true, changed: true, broadcast: { ...full, status: "discarded" } };
      }),
    requestBroadcastSend:
      options.requestBroadcastSend ??
      (async (who, input): Promise<RequestBroadcastSendResult> => {
        fakes.callers.push(who);
        fakes.requested.push(input.broadcastId);
        return {
          ok: true,
          approvalId: "apr_abcdefghijklmnopqrstuvwx",
          approvalStatus: "pending",
          created: true,
          recipients: 12,
          broadcast: full,
        };
      }),
  };
  return fakes;
}

const call = (
  fakes: Fakes,
  path: string,
  init: {
    method?: string;
    auth?: string | null;
    body?: string;
    headers?: Record<string, string>;
  } = {},
) =>
  createApp(fakes.deps).request(path, {
    method: init.method ?? "GET",
    headers: {
      ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
const json = (body: unknown) => JSON.stringify(body);
const NEW = { name: "December news", senderId: SENDER, subject: "What is new", bodyText: "Hello." };

describe("POST /v1/broadcasts", () => {
  it("answers 201 with the draft and created true", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/broadcasts", { method: "POST", body: json(NEW) });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ...fullJson, created: true });
    expect(fakes.created).toEqual([NEW]);
    expect(fakes.callers).toEqual([WRITER]);
  });

  it("gives the HTML and the Idempotency-Key to core", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/broadcasts", {
      method: "POST",
      body: json({ ...NEW, bodyHtml: "<p>Hi</p>" }),
      headers: { "idempotency-key": "abc-1" },
    });
    await call(fakes, "/v1/broadcasts", { method: "POST", body: json({ ...NEW, bodyHtml: null }) });
    expect(fakes.created).toEqual([
      { ...NEW, bodyHtml: "<p>Hi</p>", idempotencyKey: "abc-1" },
      { ...NEW, bodyHtml: null },
    ]);
  });

  it("answers 200 with created false for a repeat", async () => {
    const fakes = makeFakes({
      createBroadcast: async () => ({ ok: true, created: false, broadcast: full }),
    });
    const response = await call(fakes, "/v1/broadcasts", { method: "POST", body: json(NEW) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: ID, created: false });
  });

  it.each(["", "has space", "a".repeat(256), "caf\u00e9"])(
    "answers 400 invalid_request for the Idempotency-Key %j, before it calls core",
    async (key) => {
      const fakes = makeFakes();
      const response = await call(fakes, "/v1/broadcasts", {
        method: "POST",
        body: json(NEW),
        headers: { "idempotency-key": key },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "invalid_request", field: "Idempotency-Key" },
      });
      expect(fakes.created).toEqual([]);
    },
  );

  it.each([
    ["invalid_broadcast", 400, "subject"],
    ["sender_not_found", 404, "senderId"],
    ["key_limit_reached", 429, undefined],
    ["key_paused", 403, undefined],
  ] as const)("passes the core error %s on as status %s", async (code, status, field) => {
    const error =
      field === undefined ? { code, message: "Example." } : { code, message: "Example.", field };
    const fakes = makeFakes({ createBroadcast: async () => ({ ok: false, error }) });
    const response = await call(fakes, "/v1/broadcasts", { method: "POST", body: json(NEW) });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  });

  it("answers 403 for a key without broadcasts:write, before it reads the body", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, "/v1/broadcasts", { method: "POST", body: "not json" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_WRITE);
    expect(fakes.created).toEqual([]);
  });

  it("answers 401 without a key and with a wrong key", async () => {
    const fakes = makeFakes();
    for (const auth of [null, "Bearer x"] as const) {
      const response = await call(fakes, "/v1/broadcasts", {
        method: "POST",
        body: json(NEW),
        auth,
      });
      expect(response.status).toBe(401);
    }
    expect(fakes.created).toEqual([]);
  });

  it.each([
    ["not json", "The request body is not valid JSON"],
    ["[]", "The request body must be a JSON object"],
    ["{}", "The field name is not valid"],
    [json({ ...NEW, subject: 5 }), "The field subject is not valid"],
    [json({ ...NEW, bodyHtml: 5 }), "The field bodyHtml is not valid"],
    [json({ ...NEW, status: "draft" }), "The field status is not valid"],
  ])("answers 400 invalid_request for the body %s", async (body, text) => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/broadcasts", { method: "POST", body });
    expect(response.status).toBe(400);
    const answer = (await response.json()) as { error: { code: string; message: string } };
    expect(answer.error.code).toBe("invalid_request");
    expect(answer.error.message).toContain(text);
    expect(fakes.created).toEqual([]);
  });

  it("answers 413 for a body that is too big", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/broadcasts", {
      method: "POST",
      body: json({ ...NEW, bodyText: "x".repeat(500) }),
    });
    expect(response.status).toBe(413);
    expect(fakes.created).toEqual([]);
  });

  it("answers 405 with the Allow header for another method", async () => {
    const fakes = makeFakes();
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const response = await call(fakes, "/v1/broadcasts", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
    }
  });
});

describe("GET /v1/broadcasts", () => {
  it("answers 200 with a page, and gives the query to core", async () => {
    const fakes = makeFakes();
    const response = await call(
      fakes,
      "/v1/broadcasts?limit=5&cursor=abc&status=draft&since=2026-12-22T09:00:00Z&until=2026-12-23T09:00:00Z",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [summaryJson], nextCursor: "next" });
    expect(fakes.lists).toEqual([
      {
        limit: 5,
        cursor: "abc",
        status: "draft",
        since: new Date("2026-12-22T09:00:00Z"),
        until: new Date("2026-12-23T09:00:00Z"),
      },
    ]);
  });

  it.each(["draft", "discarded", "sending", "sent"])(
    "passes the status %s on to core",
    async (status) => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/broadcasts?status=${status}`);
      expect(response.status).toBe(200);
      expect(fakes.lists).toEqual([{ status }]);
    },
  );

  it("gives nothing extra to core when there is no query", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/broadcasts");
    expect(fakes.lists).toEqual([{}]);
  });

  it("answers 403 for a key without broadcasts:read, before it reads the query", async () => {
    const fakes = makeFakes({ caller: WRITE_ONLY });
    const response = await call(fakes, "/v1/broadcasts?nonsense=1");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_READ);
    expect(fakes.lists).toEqual([]);
  });

  it.each([
    "limit=abc",
    "limit=1&limit=2",
    "status=done",
    "since=yesterday",
    "since=2026-02-30T00:00:00Z",
    "nonsense=1",
    `cursor=${"a".repeat(201)}`,
  ])("answers 400 invalid_request for ?%s", async (query) => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/broadcasts?${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect(fakes.lists).toEqual([]);
  });

  it("passes core's invalid_limit and invalid_cursor on", async () => {
    for (const [code, field] of [
      ["invalid_limit", "limit"],
      ["invalid_cursor", "cursor"],
    ] as const) {
      const fakes = makeFakes({
        listBroadcasts: async () => ({ ok: false, error: { code, message: "Example.", field } }),
      });
      const response = await call(fakes, "/v1/broadcasts?limit=5");
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code, field } });
    }
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, "/v1/broadcasts", { auth: null })).status).toBe(401);
    expect(fakes.lists).toEqual([]);
  });
});

describe("GET /v1/broadcasts/{id}", () => {
  it("answers 200 with the draft and its words", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/broadcasts/${ID}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fullJson);
    expect(fakes.gets).toEqual([ID]);
  });

  it("answers 404 for an ID that cannot be ours, without a call to core", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/broadcasts/nonsense");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect(fakes.gets).toEqual([]);
  });

  it("passes core's not found on", async () => {
    const fakes = makeFakes({
      getBroadcast: async () => ({ ok: false, error: NOT_FOUND.error }),
    });
    expect((await call(fakes, `/v1/broadcasts/${ID}`)).status).toBe(404);
  });

  it("answers 403 for a key without broadcasts:read, even for a bad ID", async () => {
    const fakes = makeFakes({ caller: WRITE_ONLY });
    for (const id of [ID, "nonsense"]) {
      const response = await call(fakes, `/v1/broadcasts/${id}`);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_READ);
    }
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, `/v1/broadcasts/${ID}`, { auth: null })).status).toBe(401);
  });

  it("gives the no-such-route answer for a method that is not on this path", async () => {
    const fakes = makeFakes();
    for (const method of ["POST", "PUT"]) {
      const response = await call(fakes, `/v1/broadcasts/${ID}`, { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
    }
  });
});

describe("PATCH /v1/broadcasts/{id}", () => {
  it("answers 200 with the new draft and changed, and gives only the fields that were sent", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/broadcasts/${ID}`, {
      method: "PATCH",
      body: json({ subject: "New", bodyHtml: null }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...fullJson, revision: 2, changed: true });
    expect(fakes.updated).toEqual([{ broadcastId: ID, subject: "New", bodyHtml: null }]);
  });

  it("gives all five fields to core when all are sent", async () => {
    const fakes = makeFakes();
    const all = { name: "N", senderId: SENDER, subject: "S", bodyText: "T", bodyHtml: "<p>H</p>" };
    await call(fakes, `/v1/broadcasts/${ID}`, { method: "PATCH", body: json(all) });
    expect(fakes.updated).toEqual([{ broadcastId: ID, ...all }]);
  });

  it("passes core errors on", async () => {
    const fakes = makeFakes({
      updateBroadcast: async () => ({
        ok: false,
        error: { code: "broadcast_not_draft", message: "Example.", field: "id" },
      }),
    });
    const response = await call(fakes, `/v1/broadcasts/${ID}`, {
      method: "PATCH",
      body: json({ name: "N" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "broadcast_not_draft" } });
  });

  it("answers 403 for a key without broadcasts:write, and 404 for a bad ID", async () => {
    const reader = makeFakes({ caller: READER });
    const response = await call(reader, `/v1/broadcasts/${ID}`, {
      method: "PATCH",
      body: json({ name: "N" }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_WRITE);
    const fakes = makeFakes();
    const bad = await call(fakes, "/v1/broadcasts/nonsense", {
      method: "PATCH",
      body: json({ name: "N" }),
    });
    expect(bad.status).toBe(404);
    expect(await bad.json()).toEqual(NOT_FOUND);
    expect([...reader.updated, ...fakes.updated]).toEqual([]);
  });

  it.each([
    ["not json"],
    [json({ status: "discarded" })],
    [json({ revision: 5 })],
    [json({ name: 5 })],
    [json({ id: ID })],
  ])("answers 400 invalid_request for the body %s", async (body) => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/broadcasts/${ID}`, { method: "PATCH", body });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect(fakes.updated).toEqual([]);
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/broadcasts/${ID}`, {
      method: "PATCH",
      body: json({ name: "N" }),
      auth: null,
    });
    expect(response.status).toBe(401);
  });
});

describe("DELETE /v1/broadcasts/{id}", () => {
  it("answers 200 with the discarded draft and changed", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/broadcasts/${ID}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...fullJson, status: "discarded", changed: true });
    expect(fakes.discarded).toEqual([ID]);
  });

  it("passes core's not found on, and answers 404 for a bad ID without a call", async () => {
    const fakes = makeFakes({
      discardBroadcast: async () => ({ ok: false, error: NOT_FOUND.error }),
    });
    expect((await call(fakes, `/v1/broadcasts/${ID}`, { method: "DELETE" })).status).toBe(404);
    const other = makeFakes();
    const bad = await call(other, "/v1/broadcasts/nonsense", { method: "DELETE" });
    expect(bad.status).toBe(404);
    expect(other.discarded).toEqual([]);
  });

  it("answers 403 for a key without broadcasts:write, and 401 without a key", async () => {
    const reader = makeFakes({ caller: READER });
    const response = await call(reader, `/v1/broadcasts/${ID}`, { method: "DELETE" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_WRITE);
    const fakes = makeFakes();
    expect(
      (await call(fakes, `/v1/broadcasts/${ID}`, { method: "DELETE", auth: null })).status,
    ).toBe(401);
    expect([...reader.discarded, ...fakes.discarded]).toEqual([]);
  });
});

describe("POST /v1/broadcasts/{id}/request-send", () => {
  it("answers 202 with the request, and sends nothing", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/broadcasts/${ID}/request-send`, { method: "POST" });
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      id: ID,
      revision: 1,
      status: "draft",
      recipients: 12,
      approval: { id: "apr_abcdefghijklmnopqrstuvwx", status: "pending" },
    });
    expect(fakes.requested).toEqual([ID]);
  });

  it.each([
    ["sender_domain_not_verified", 403],
    ["broadcast_no_recipients", 409],
    ["broadcast_not_draft", 409],
    ["approval_required", 409],
    ["key_limit_reached", 429],
  ] as const)("passes the core error %s on as status %s", async (code, status) => {
    const fakes = makeFakes({
      requestBroadcastSend: async () => ({ ok: false, error: { code, message: "Example." } }),
    });
    const response = await call(fakes, `/v1/broadcasts/${ID}/request-send`, { method: "POST" });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Example." } });
  });

  it("answers 403 for a key without broadcasts:write, 404 for a bad ID, 401 without a key", async () => {
    const reader = makeFakes({ caller: READER });
    const forbidden = await call(reader, `/v1/broadcasts/${ID}/request-send`, { method: "POST" });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual(MISSING_WRITE);
    const fakes = makeFakes();
    expect(
      (await call(fakes, "/v1/broadcasts/nonsense/request-send", { method: "POST" })).status,
    ).toBe(404);
    expect(
      (await call(fakes, `/v1/broadcasts/${ID}/request-send`, { method: "POST", auth: null }))
        .status,
    ).toBe(401);
    expect([...reader.requested, ...fakes.requested]).toEqual([]);
  });

  it("has no route that approves or releases a broadcast, and none that reads or drops a request", async () => {
    const fakes = makeFakes();
    for (const [path, method] of [
      [`/v1/broadcasts/${ID}/approve`, "POST"],
      [`/v1/broadcasts/${ID}/request-send`, "GET"],
      [`/v1/broadcasts/${ID}/request-send`, "DELETE"],
    ] as const) {
      const response = await call(fakes, path, { method });
      expect(response.status).toBe(404);
    }
    expect(fakes.requested).toEqual([]);
  });
});
