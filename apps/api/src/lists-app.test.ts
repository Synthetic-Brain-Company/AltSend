import type {
  AddListContactsResult,
  AuthenticateResult,
  CreateListResult,
  DeleteListResult,
  GetListResult,
  KeyCaller,
  ListListContactsInput,
  ListListContactsResult,
  ListListsInput,
  ListListsResult,
  ListSummary,
  RemoveListContactResult,
  RenameListResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The list routes, with every dependency faked (D-103).
const SECRET = `sk_${"A".repeat(43)}`;
const ID = "lst_abcdefghijklmnopqrstuvwx";
const CONTACT = "ctc_abcdefghijklmnopqrstuvwx";
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["lists:write", "lists:read", "contacts:read"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["lists:read", "contacts:read"] };
const LISTS_ONLY: KeyCaller = { ...WRITER, scopes: ["lists:read"] };
const CONTACTS_ONLY: KeyCaller = { ...WRITER, scopes: ["contacts:read"] };
const MISSING_WRITE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot change lists. Use a key with the lists:write scope.",
  },
};
const MISSING_READ = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read lists. Use a key with the lists:read scope.",
  },
};
const MISSING_CONTACTS = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
  },
};
const NOT_FOUND = {
  error: {
    code: "list_not_found" as const,
    message: "No list with this ID. Check the ID and try again.",
    field: "id",
  },
};

const summary: ListSummary = {
  id: ID,
  name: "Customers",
  memberCount: 3,
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
  updatedAt: new Date("2026-12-22T09:00:09.000Z"),
};
const summaryJson = {
  ...summary,
  createdAt: "2026-12-22T09:00:09.000Z",
  updatedAt: "2026-12-22T09:00:09.000Z",
};

type Fakes = {
  deps: AppDeps;
  created: { name: string }[];
  lists: ListListsInput[];
  gets: string[];
  renamed: { listId: string; name: string }[];
  deleted: string[];
  added: { listId: string; contactIds: string[] }[];
  removed: { listId: string; contactId: string }[];
  members: ListListContactsInput[];
  callers: KeyCaller[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    createList?: AppDeps["createList"];
    listLists?: AppDeps["listLists"];
    getList?: AppDeps["getList"];
    renameList?: AppDeps["renameList"];
    deleteList?: AppDeps["deleteList"];
    addListContacts?: AppDeps["addListContacts"];
    removeListContact?: AppDeps["removeListContact"];
    listListContacts?: AppDeps["listListContacts"];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    created: [],
    lists: [],
    gets: [],
    renamed: [],
    deleted: [],
    added: [],
    removed: [],
    members: [],
    callers: [],
  };
  const caller = options.caller ?? WRITER;
  const never = (what: string) => async () => {
    throw new Error(`The list routes must not ${what}.`);
  };
  fakes.deps = {
    maxRequestBytes: 400,
    authenticate: async (secret): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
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
    deleteTemplate: never("delete a template"),
    deleteSegment: never("delete a segment"),
    mergeContacts: never("merge contacts"),
    pullBackSendTime: never("pull back a send time"),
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
    createBroadcast: never("make a broadcast"),
    listBroadcasts: never("list broadcasts"),
    getBroadcast: never("read a broadcast"),
    updateBroadcast: never("change a broadcast"),
    discardBroadcast: never("discard a broadcast"),
    requestBroadcastSend: never("ask to send a broadcast"),
    createList:
      options.createList ??
      (async (who, input): Promise<CreateListResult> => {
        fakes.callers.push(who);
        fakes.created.push(input);
        return { ok: true, created: true, list: { ...summary, memberCount: 0 } };
      }),
    listLists:
      options.listLists ??
      (async (who, input): Promise<ListListsResult> => {
        fakes.callers.push(who);
        fakes.lists.push(input);
        return { ok: true, lists: [summary], nextCursor: "next" };
      }),
    getList:
      options.getList ??
      (async (who, input): Promise<GetListResult> => {
        fakes.callers.push(who);
        fakes.gets.push(input.listId);
        return { ok: true, list: summary };
      }),
    renameList:
      options.renameList ??
      (async (who, input): Promise<RenameListResult> => {
        fakes.callers.push(who);
        fakes.renamed.push(input);
        return { ok: true, changed: true, list: { ...summary, name: input.name } };
      }),
    deleteList:
      options.deleteList ??
      (async (who, input): Promise<DeleteListResult> => {
        fakes.callers.push(who);
        fakes.deleted.push(input.listId);
        return {
          ok: true,
          outcome: "approval_pending",
          listId: input.listId,
          approvalId: "apr_abcdefghijklmnopqrstuvwx",
        };
      }),
    addListContacts:
      options.addListContacts ??
      (async (who, input): Promise<AddListContactsResult> => {
        fakes.callers.push(who);
        fakes.added.push(input);
        return { ok: true, added: 2, existing: 1 };
      }),
    removeListContact:
      options.removeListContact ??
      (async (who, input): Promise<RemoveListContactResult> => {
        fakes.callers.push(who);
        fakes.removed.push(input);
        return { ok: true, removed: true };
      }),
    listListContacts:
      options.listListContacts ??
      (async (who, input): Promise<ListListContactsResult> => {
        fakes.callers.push(who);
        fakes.members.push(input);
        return {
          ok: true,
          contacts: [{ id: CONTACT, email: "ada@example.org", subscriptionStatus: "subscribed" }],
          nextCursor: null,
        };
      }),
  };
  return fakes;
}

const call = (
  fakes: Fakes,
  path: string,
  init: { method?: string; auth?: string | null; body?: string } = {},
) =>
  createApp(fakes.deps).request(path, {
    method: init.method ?? "GET",
    headers: {
      ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
const json = (body: unknown) => JSON.stringify(body);

describe("POST /v1/lists", () => {
  it("answers 201 with the list and created true", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/lists", {
      method: "POST",
      body: json({ name: "Customers" }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ...summaryJson, memberCount: 0, created: true });
    expect(fakes.created).toEqual([{ name: "Customers" }]);
    expect(fakes.callers).toEqual([WRITER]);
  });

  it("answers 200 with created false when the list was there", async () => {
    const fakes = makeFakes({
      createList: async () => ({ ok: true, created: false, list: summary }),
    });
    const response = await call(fakes, "/v1/lists", {
      method: "POST",
      body: json({ name: "Customers" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...summaryJson, created: false });
  });

  it.each([
    ["invalid_list", 400, "name"],
    ["key_limit_reached", 429, undefined],
    ["key_paused", 403, undefined],
  ] as const)("passes the core error %s on as status %s", async (code, status, field) => {
    const error =
      field === undefined ? { code, message: "Example." } : { code, message: "Example.", field };
    const fakes = makeFakes({ createList: async () => ({ ok: false, error }) });
    const response = await call(fakes, "/v1/lists", {
      method: "POST",
      body: json({ name: "x" }),
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  });

  it("answers 403 for a key without lists:write, before it reads the body", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, "/v1/lists", { method: "POST", body: "not json" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_WRITE);
    expect(fakes.created).toEqual([]);
  });

  it("answers 401 without a key and with a wrong key", async () => {
    const fakes = makeFakes();
    for (const auth of [null, "Bearer x"] as const) {
      const response = await call(fakes, "/v1/lists", {
        method: "POST",
        body: json({ name: "x" }),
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
    [json({ name: 5 }), "The field name is not valid"],
    [json({ name: "x", id: "lst_x" }), "The field id is not valid"],
  ])("answers 400 invalid_request for the body %s", async (body, text) => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/lists", { method: "POST", body });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", message: expect.stringContaining(text) },
    });
    expect(fakes.created).toEqual([]);
  });

  it("answers 413 for a body over the limit", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/lists", {
      method: "POST",
      body: json({ name: "x".repeat(500) }),
    });
    expect(response.status).toBe(413);
    expect(fakes.created).toEqual([]);
  });
});

describe("GET /v1/lists", () => {
  it("answers 200 with the page and gives core the filters", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(
      fakes,
      "/v1/lists?limit=5&cursor=abc&since=2026-12-01T00:00:00Z&until=2026-12-30T00:00:00Z",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [summaryJson], nextCursor: "next" });
    expect(fakes.lists).toEqual([
      {
        limit: 5,
        cursor: "abc",
        since: new Date("2026-12-01T00:00:00Z"),
        until: new Date("2026-12-30T00:00:00Z"),
      },
    ]);
  });

  it("gives core nothing extra when there is no filter", async () => {
    const fakes = makeFakes({ caller: READER });
    await call(fakes, "/v1/lists");
    expect(fakes.lists).toEqual([{}]);
  });

  it.each([
    "?limit=abc",
    "?limit=12345",
    "?since=yesterday",
    "?until=2026-13-45",
    "?status=draft",
    `?cursor=${"a".repeat(201)}`,
  ])("answers 400 invalid_request for the query %s", async (query) => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, `/v1/lists${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect(fakes.lists).toEqual([]);
  });

  it("answers 403 without lists:read, before it reads the query", async () => {
    const fakes = makeFakes({ caller: { ...WRITER, scopes: ["lists:write"] } });
    const response = await call(fakes, "/v1/lists?limit=abc");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_READ);
  });

  it("passes core errors on", async () => {
    const error = { code: "invalid_cursor" as const, message: "Example.", field: "cursor" };
    const fakes = makeFakes({ listLists: async () => ({ ok: false, error }) });
    const response = await call(fakes, "/v1/lists");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
  });

  it("answers 405 with Allow for other methods", async () => {
    const fakes = makeFakes();
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await call(fakes, "/v1/lists", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
    }
  });
});

describe("GET /v1/lists/{id}", () => {
  it("answers 200 with the list", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, `/v1/lists/${ID}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summaryJson);
    expect(fakes.gets).toEqual([ID]);
  });

  it("answers 404 for an ID that cannot be ours, without calling core", async () => {
    const fakes = makeFakes({ caller: READER });
    for (const id of ["nope", "lst_short", "bct_abcdefghijklmnopqrstuvwx"]) {
      const response = await call(fakes, `/v1/lists/${id}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(NOT_FOUND);
    }
    expect(fakes.gets).toEqual([]);
  });

  it("answers 403 without lists:read, before it looks at the ID", async () => {
    const fakes = makeFakes({ caller: CONTACTS_ONLY });
    const response = await call(fakes, "/v1/lists/nope");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_READ);
  });

  it("passes the not found of core on", async () => {
    const fakes = makeFakes({ getList: async () => ({ ok: false, error: NOT_FOUND.error }) });
    const response = await call(fakes, `/v1/lists/${ID}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
  });
});

describe("PATCH /v1/lists/{id}", () => {
  it("renames and answers 200 with changed", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/lists/${ID}`, {
      method: "PATCH",
      body: json({ name: "Clients" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...summaryJson, name: "Clients", changed: true });
    expect(fakes.renamed).toEqual([{ listId: ID, name: "Clients" }]);
  });

  it("answers 404 for a bad ID before it reads the body, and 403 before the ID", async () => {
    const fakes = makeFakes();
    const notFound = await call(fakes, "/v1/lists/nope", { method: "PATCH", body: "not json" });
    expect(notFound.status).toBe(404);
    const denied = makeFakes({ caller: READER });
    const response = await call(denied, "/v1/lists/nope", { method: "PATCH", body: "not json" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_WRITE);
    expect(fakes.renamed).toEqual([]);
  });

  it.each([
    [json({}), "The field name is not valid"],
    [json({ name: 1 }), "The field name is not valid"],
    [json({ name: "x", extra: true }), "The field extra is not valid"],
  ])("answers 400 for the body %s", async (body, text) => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/lists/${ID}`, { method: "PATCH", body });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringContaining(text) },
    });
    expect(fakes.renamed).toEqual([]);
  });

  it("passes the core error list_name_taken on as 409", async () => {
    const error = { code: "list_name_taken" as const, message: "Example.", field: "name" };
    const fakes = makeFakes({ renameList: async () => ({ ok: false, error }) });
    const response = await call(fakes, `/v1/lists/${ID}`, {
      method: "PATCH",
      body: json({ name: "x" }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error });
  });
});

describe("DELETE /v1/lists/{id}", () => {
  it("answers 202 with the approval, and says it deleted nothing", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/lists/${ID}`, { method: "DELETE" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      id: ID,
      approval: { id: "apr_abcdefghijklmnopqrstuvwx", status: "pending" },
    });
    expect(fakes.deleted).toEqual([ID]);
  });

  it("answers 200 deleted true after a person approved", async () => {
    const fakes = makeFakes({
      deleteList: async (_who, input) => ({ ok: true, outcome: "deleted", listId: input.listId }),
    });
    const response = await call(fakes, `/v1/lists/${ID}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: ID, deleted: true });
  });

  it.each([
    ["list_in_use", 409],
    ["approval_required", 409],
    ["list_not_found", 404],
    ["key_limit_reached", 429],
  ] as const)("passes the core error %s on as status %s", async (code, status) => {
    const error = { code, message: "Example." };
    const fakes = makeFakes({ deleteList: async () => ({ ok: false, error }) });
    const response = await call(fakes, `/v1/lists/${ID}`, { method: "DELETE" });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  });

  it("answers 403 without lists:write and 404 for a bad ID, without calling core", async () => {
    const denied = makeFakes({ caller: READER });
    const forbidden = await call(denied, `/v1/lists/${ID}`, { method: "DELETE" });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual(MISSING_WRITE);
    const fakes = makeFakes();
    const notFound = await call(fakes, "/v1/lists/nope", { method: "DELETE" });
    expect(notFound.status).toBe(404);
    expect(denied.deleted).toEqual([]);
    expect(fakes.deleted).toEqual([]);
  });
});

describe("POST /v1/lists/{id}/contacts", () => {
  it("adds the contacts and answers the counts", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/lists/${ID}/contacts`, {
      method: "POST",
      body: json({ contactIds: [CONTACT] }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ added: 2, existing: 1 });
    expect(fakes.added).toEqual([{ listId: ID, contactIds: [CONTACT] }]);
  });

  it.each([
    [json({}), "The field contactIds is not valid"],
    [json({ contactIds: "x" }), "The field contactIds is not valid"],
    [json({ contactIds: [1] }), "contactIds"],
    [json({ contactIds: [], extra: 1 }), "The field extra is not valid"],
  ])("answers 400 for the body %s", async (body, text) => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/lists/${ID}/contacts`, { method: "POST", body });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringContaining(text) },
    });
    expect(fakes.added).toEqual([]);
  });

  it("answers 413 when the body is too big", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/lists/${ID}/contacts`, {
      method: "POST",
      body: json({ contactIds: Array.from({ length: 40 }, () => CONTACT) }),
    });
    expect(response.status).toBe(413);
    expect(fakes.added).toEqual([]);
  });

  it("answers 403 and 404 before the body, and passes core errors on", async () => {
    const denied = makeFakes({ caller: READER });
    expect(
      (await call(denied, `/v1/lists/${ID}/contacts`, { method: "POST", body: "x" })).status,
    ).toBe(403);
    const fakes = makeFakes();
    expect(
      (await call(fakes, "/v1/lists/nope/contacts", { method: "POST", body: "x" })).status,
    ).toBe(404);
    const error = {
      code: "contact_not_found" as const,
      message: "Example.",
      field: "contactIds.1",
    };
    const failing = makeFakes({ addListContacts: async () => ({ ok: false, error }) });
    const response = await call(failing, `/v1/lists/${ID}/contacts`, {
      method: "POST",
      body: json({ contactIds: [CONTACT] }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error });
  });
});

describe("GET /v1/lists/{id}/contacts", () => {
  it("answers 200 with the page and gives core the paging", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, `/v1/lists/${ID}/contacts?limit=7&cursor=abc`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ id: CONTACT, email: "ada@example.org", subscriptionStatus: "subscribed" }],
      nextCursor: null,
    });
    expect(fakes.members).toEqual([{ listId: ID, limit: 7, cursor: "abc" }]);
  });

  it("needs both lists:read and contacts:read", async () => {
    const noContacts = makeFakes({ caller: LISTS_ONLY });
    const first = await call(noContacts, `/v1/lists/${ID}/contacts`);
    expect(first.status).toBe(403);
    expect(await first.json()).toEqual(MISSING_CONTACTS);
    const noLists = makeFakes({ caller: CONTACTS_ONLY });
    const second = await call(noLists, `/v1/lists/${ID}/contacts`);
    expect(second.status).toBe(403);
    expect(await second.json()).toEqual(MISSING_READ);
    expect(noContacts.members).toEqual([]);
    expect(noLists.members).toEqual([]);
  });

  it.each(["?limit=abc", "?since=2026-12-01T00:00:00Z", `?cursor=${"a".repeat(201)}`])(
    "answers 400 for the query %s",
    async (query) => {
      const fakes = makeFakes({ caller: READER });
      const response = await call(fakes, `/v1/lists/${ID}/contacts${query}`);
      expect(response.status).toBe(400);
      expect(fakes.members).toEqual([]);
    },
  );

  it("answers 404 for a bad ID without calling core", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, "/v1/lists/nope/contacts");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect(fakes.members).toEqual([]);
  });
});

describe("DELETE /v1/lists/{id}/contacts/{contactId}", () => {
  it("takes the contact off and answers removed", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/lists/${ID}/contacts/${CONTACT}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ removed: true });
    expect(fakes.removed).toEqual([{ listId: ID, contactId: CONTACT }]);
  });

  it("answers removed false when it was not there", async () => {
    const fakes = makeFakes({ removeListContact: async () => ({ ok: true, removed: false }) });
    const response = await call(fakes, `/v1/lists/${ID}/contacts/${CONTACT}`, {
      method: "DELETE",
    });
    expect(await response.json()).toEqual({ removed: false });
  });

  it("answers 403 without lists:write, 404 for a bad list ID, and passes core errors on", async () => {
    const denied = makeFakes({ caller: READER });
    const forbidden = await call(denied, `/v1/lists/${ID}/contacts/${CONTACT}`, {
      method: "DELETE",
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual(MISSING_WRITE);
    const fakes = makeFakes();
    const notFound = await call(fakes, `/v1/lists/nope/contacts/${CONTACT}`, {
      method: "DELETE",
    });
    expect(notFound.status).toBe(404);
    const error = { code: "contact_not_found" as const, message: "Example.", field: "contactId" };
    const failing = makeFakes({ removeListContact: async () => ({ ok: false, error }) });
    const response = await call(failing, `/v1/lists/${ID}/contacts/nope`, { method: "DELETE" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error });
    expect(denied.removed).toEqual([]);
    expect(fakes.removed).toEqual([]);
  });
});
