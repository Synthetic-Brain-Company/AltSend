import type {
  AuthenticateResult,
  ChangeKeyResult,
  CreateApiKeyResult,
  CreateKeyAsInput,
  KeyCaller,
  KeyRead,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The routes that make, revoke and pause a key, with every dependency faked (D-100).
const SECRET = `sk_${"A".repeat(43)}`;
const KEY_ID = "key_abcdefghijklmnopqrstuvwx";
const MANAGER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_manager",
  scopes: ["keys:write"],
};
const READER: KeyCaller = { ...MANAGER, scopes: ["keys:read"] };
const MISSING_WRITE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot change API keys. Use a key with the keys:write scope.",
  },
};
const NOT_FOUND = {
  error: {
    code: "key_not_found" as const,
    message: "No API key with this ID. Check the ID and try again.",
    field: "id",
  },
};

const key: KeyRead = {
  id: KEY_ID,
  name: "Example key",
  last4: "ab12",
  scopes: ["emails:read"],
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
  revokedAt: null,
  pausedAt: null,
  approvalMode: "pending_approval",
  dailyWriteLimit: null,
  expiresAt: null,
};
const keyJson = { ...key, createdAt: "2026-12-22T09:00:09.000Z" };
const made = {
  id: KEY_ID,
  name: "Example key",
  scopes: ["emails:read" as const],
  last4: "ab12",
  approvalMode: "pending_approval" as const,
  dailyWriteLimit: null,
  expiresAt: null,
  secret: `sk_${"B".repeat(43)}`,
};

type Fakes = {
  deps: AppDeps;
  created: { caller: KeyCaller; input: CreateKeyAsInput }[];
  revoked: { caller: KeyCaller; input: { keyId: string } }[];
  paused: { caller: KeyCaller; input: { keyId: string } }[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    authenticate?: AppDeps["authenticate"];
    createKey?: AppDeps["createKey"];
    revokeKey?: AppDeps["revokeKey"];
    pauseKey?: AppDeps["pauseKey"];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    created: [],
    revoked: [],
    paused: [],
  };
  const caller = options.caller ?? MANAGER;
  const never = (what: string) => async () => {
    throw new Error(`The key control routes must not ${what}.`);
  };
  fakes.deps = {
    maxRequestBytes: 300,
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
    createBroadcast: never("make a broadcast"),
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
    listBroadcasts: never("list broadcasts"),
    getBroadcast: never("read a broadcast"),
    updateBroadcast: never("change a broadcast"),
    discardBroadcast: never("discard a broadcast"),
    requestBroadcastSend: never("ask for a broadcast send"),
    createKey:
      options.createKey ??
      (async (who, input): Promise<CreateApiKeyResult> => {
        fakes.created.push({ caller: who, input });
        return { ok: true, key: made };
      }),
    revokeKey:
      options.revokeKey ??
      (async (who, input): Promise<ChangeKeyResult> => {
        fakes.revoked.push({ caller: who, input });
        return {
          ok: true,
          changed: true,
          key: { ...key, revokedAt: new Date("2026-12-22T10:00:00.000Z") },
        };
      }),
    pauseKey:
      options.pauseKey ??
      (async (who, input): Promise<ChangeKeyResult> => {
        fakes.paused.push({ caller: who, input });
        return {
          ok: true,
          changed: true,
          key: { ...key, pausedAt: new Date("2026-12-22T10:00:00.000Z") },
        };
      }),
    rotateKey: async () => {
      throw new Error("The route should not call rotateKey.");
    },
    changeKey: async () => {
      throw new Error("The route should not call changeKey.");
    },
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

const post = (fakes: Fakes, body: unknown, init: { auth?: string | null } = {}) =>
  call(fakes, "/v1/keys", { method: "POST", body: JSON.stringify(body), ...init });

describe("POST /v1/keys", () => {
  it("answers 201 with the key and its secret, and no store header", async () => {
    const fakes = makeFakes();
    const response = await post(fakes, { name: "Example key", scopes: ["emails:read"] });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(made);
    expect(fakes.created).toEqual([
      { caller: MANAGER, input: { name: "Example key", scopes: ["emails:read"] } },
    ]);
  });

  it("gives core the mode and the limit, and null removes the limit", async () => {
    const fakes = makeFakes();
    await post(fakes, {
      name: "Example key",
      scopes: ["emails:read"],
      approvalMode: "blocked",
      dailyWriteLimit: 40,
    });
    await post(fakes, { name: "B", scopes: ["emails:read"], dailyWriteLimit: null });
    expect(fakes.created.map((c) => c.input)).toEqual([
      {
        name: "Example key",
        scopes: ["emails:read"],
        approvalMode: "blocked",
        dailyWriteLimit: 40,
      },
      { name: "B", scopes: ["emails:read"], dailyWriteLimit: null },
    ]);
  });

  it.each([
    ["invalid_scopes", 400, "scopes"],
    ["invalid_key_name", 400, "name"],
    ["invalid_approval_mode", 400, "approvalMode"],
    ["invalid_key_limit", 400, "dailyWriteLimit"],
    ["key_limit_reached", 429, undefined],
    ["missing_scope", 403, undefined],
  ] as const)("passes the core error %s on as status %s", async (code, status, field) => {
    const error =
      field === undefined ? { code, message: "Example." } : { code, message: "Example.", field };
    const fakes = makeFakes({ createKey: async () => ({ ok: false, error }) });
    const response = await post(fakes, { name: "Example key", scopes: ["emails:read"] });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  });

  it("answers 403 missing_scope for a key without keys:write, before it reads the body", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, "/v1/keys", { method: "POST", body: "not json" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(MISSING_WRITE);
    expect(fakes.created).toEqual([]);
  });

  it("answers 401 for a missing key and a wrong key", async () => {
    const fakes = makeFakes();
    expect((await post(fakes, { name: "A", scopes: ["emails:read"] }, { auth: null })).status).toBe(
      401,
    );
    expect(
      (await post(fakes, { name: "A", scopes: ["emails:read"] }, { auth: "Bearer x" })).status,
    ).toBe(401);
    expect(fakes.created).toEqual([]);
  });

  it("answers 403 key_paused for a paused key, so the kill switch holds on every route", async () => {
    const fakes = makeFakes({
      authenticate: async () => ({
        ok: false,
        error: { code: "key_paused", message: "This API key is paused." },
      }),
    });
    for (const response of [
      await post(fakes, { name: "A", scopes: ["emails:read"] }),
      await call(fakes, `/v1/keys/${KEY_ID}`, { method: "DELETE" }),
      await call(fakes, `/v1/keys/${KEY_ID}/pause`, { method: "POST" }),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: { code: "key_paused", message: "This API key is paused." },
      });
    }
    expect(fakes.created).toEqual([]);
  });

  it.each([
    ["not json", "The request body is not valid JSON"],
    ["[]", "The request body must be a JSON object"],
    ["{}", "The field name is not valid"],
    ['{"name":"A"}', "The field scopes is not valid"],
    ['{"name":"A","scopes":"emails:read"}', "The field scopes is not valid"],
    ['{"name":"A","scopes":[1]}', "The field scopes.0 is not valid"],
    ['{"name":"A","scopes":[],"dailyWriteLimit":"5"}', "The field dailyWriteLimit is not valid"],
    ['{"name":"A","scopes":[],"extra":1}', "The field extra is not valid"],
  ])("answers 400 invalid_request for the body %s", async (body, text) => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/keys", { method: "POST", body });
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("invalid_request");
    expect(json.error.message).toContain(text);
    expect(fakes.created).toEqual([]);
  });

  it("answers 413 for a body that is too big", async () => {
    const fakes = makeFakes();
    const response = await post(fakes, { name: "x".repeat(400), scopes: ["emails:read"] });
    expect(response.status).toBe(413);
    expect(fakes.created).toEqual([]);
  });
});

describe("DELETE /v1/keys/{id}", () => {
  it("answers 200 with the revoked key and whether it changed", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/keys/${KEY_ID}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ...keyJson,
      revokedAt: "2026-12-22T10:00:00.000Z",
      changed: true,
    });
    expect(fakes.revoked).toEqual([{ caller: MANAGER, input: { keyId: KEY_ID } }]);
  });

  it("answers 200 and changed false when the key was already revoked", async () => {
    const fakes = makeFakes({
      revokeKey: async () => ({
        ok: true,
        changed: false,
        key: { ...key, revokedAt: new Date("2026-12-22T10:00:00.000Z") },
      }),
    });
    const response = await call(fakes, `/v1/keys/${KEY_ID}`, { method: "DELETE" });
    expect(await response.json()).toMatchObject({ changed: false });
  });

  it("passes a core not-found on", async () => {
    const fakes = makeFakes({ revokeKey: async () => ({ ok: false, error: NOT_FOUND.error }) });
    const response = await call(fakes, `/v1/keys/${KEY_ID}`, { method: "DELETE" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
  });

  it("answers 403 for a key without keys:write, even for a bad ID, and 404 for a bad ID", async () => {
    const reader = makeFakes({ caller: READER });
    for (const id of [KEY_ID, "nonsense"]) {
      const response = await call(reader, `/v1/keys/${id}`, { method: "DELETE" });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_WRITE);
    }
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/keys/nonsense", { method: "DELETE" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect([...reader.revoked, ...fakes.revoked]).toEqual([]);
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, `/v1/keys/${KEY_ID}`, { method: "DELETE", auth: null })).status).toBe(
      401,
    );
    expect(fakes.revoked).toEqual([]);
  });
});

describe("POST /v1/keys/{id}/pause", () => {
  it("answers 200 with the paused key and whether it changed", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/keys/${KEY_ID}/pause`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ...keyJson,
      pausedAt: "2026-12-22T10:00:00.000Z",
      changed: true,
    });
    expect(fakes.paused).toEqual([{ caller: MANAGER, input: { keyId: KEY_ID } }]);
  });

  it("passes a core error on", async () => {
    const fakes = makeFakes({ pauseKey: async () => ({ ok: false, error: NOT_FOUND.error }) });
    expect((await call(fakes, `/v1/keys/${KEY_ID}/pause`, { method: "POST" })).status).toBe(404);
  });

  it("answers 403 for a key without keys:write, even for a bad ID, and 404 for a bad ID", async () => {
    const reader = makeFakes({ caller: READER });
    for (const id of [KEY_ID, "nonsense"]) {
      const response = await call(reader, `/v1/keys/${id}/pause`, { method: "POST" });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_WRITE);
    }
    const fakes = makeFakes();
    expect((await call(fakes, "/v1/keys/nonsense/pause", { method: "POST" })).status).toBe(404);
    expect([...reader.paused, ...fakes.paused]).toEqual([]);
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/keys/${KEY_ID}/pause`, { method: "POST", auth: null });
    expect(response.status).toBe(401);
  });

  it("has no route to resume a key, so a paused key cannot be freed through the API", async () => {
    const fakes = makeFakes();
    for (const [path, method] of [
      [`/v1/keys/${KEY_ID}/resume`, "POST"],
      [`/v1/keys/${KEY_ID}/pause`, "DELETE"],
      [`/v1/keys/${KEY_ID}/pause`, "PUT"],
      [`/v1/keys/${KEY_ID}`, "PUT"],
    ] as const) {
      const response = await call(fakes, path, { method });
      expect(response.status).toBe(404);
    }
    expect([...fakes.paused, ...fakes.revoked, ...fakes.created]).toEqual([]);
  });
});
