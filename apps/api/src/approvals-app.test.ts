import type {
  ApprovalRead,
  AuthenticateResult,
  GetApprovalResult,
  KeyCaller,
  ListApprovalsInput,
  ListApprovalsResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/approvals routes, with every dependency faked (D-098).
const SECRET = `sk_${"A".repeat(43)}`;
const APPROVAL_ID = "apr_abcdefghijklmnopqrstuvwx";
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["approvals:read"],
};
const OTHER_SCOPES: KeyCaller = {
  ...READER,
  scopes: ["emails:read", "contacts:read", "domains:read", "keys:read", "activity:read"],
};
const MISSING_SCOPE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read approval requests. Use a key with the approvals:read scope.",
  },
};
const NOT_FOUND = {
  error: {
    code: "approval_not_found",
    message: "No approval request with this ID. Check the ID and try again.",
    field: "id",
  },
};

const approval: ApprovalRead = {
  id: APPROVAL_ID,
  kind: "broadcast_send",
  status: "approved",
  subjectType: "broadcast",
  subjectId: "bct_abcdefghijklmnopqrstuvwx",
  summary: "Send the spring sale email to 120 people.",
  requestedByType: "agent",
  requestedById: "key_abcdefghijklmnopqrstuvwx",
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
  decidedAt: new Date("2026-12-22T09:05:00.000Z"),
  decidedById: "usr_abcdefghijklmnopqrstuvwx",
  decisionNote: "Fine.",
  usedAt: null,
};
const approvalJson = {
  ...approval,
  createdAt: "2026-12-22T09:00:09.000Z",
  decidedAt: "2026-12-22T09:05:00.000Z",
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  lists: { caller: KeyCaller; input: ListApprovalsInput }[];
  gets: { caller: KeyCaller; input: { approvalId: string } }[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    listApprovals?: AppDeps["listApprovals"];
    getApproval?: AppDeps["getApproval"];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    authenticated: [],
    lists: [],
    gets: [],
  };
  const caller = options.caller ?? READER;
  const never = (what: string) => async () => {
    throw new Error(`The approval routes must not ${what}.`);
  };
  fakes.deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret): Promise<AuthenticateResult> => {
      fakes.authenticated.push(secret);
      return secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } };
    },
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
    listConsents: never("list consent records"),
    listPauses: never("list pauses"),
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
    createKey: never("make a key"),
    revokeKey: never("revoke a key"),
    pauseKey: never("pause a key"),
    rotateKey: never("rotateKey"),
    changeKey: never("changeKey"),
    addDomain: never("add a domain"),
    verifyDomain: never("verify a domain"),
    removeDomain: never("remove a domain"),
    getDomainRecords: never("read domain records"),
    listApprovals:
      options.listApprovals ??
      (async (who, input): Promise<ListApprovalsResult> => {
        fakes.lists.push({ caller: who, input });
        return { ok: true, approvals: [approval], nextCursor: "next-cursor_1" };
      }),
    getApproval:
      options.getApproval ??
      (async (who, input): Promise<GetApprovalResult> => {
        fakes.gets.push({ caller: who, input });
        return { ok: true, approval };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, path: string, init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(`/v1/approvals${path}`, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/approvals", () => {
  it("answers 200 with the page, with dates as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: [approvalJson], nextCursor: "next-cursor_1" });
  });

  it("answers an empty page and a null cursor at the end of the list", async () => {
    const fakes = makeFakes({
      listApprovals: async () => ({ ok: true, approvals: [], nextCursor: null }),
    });
    expect(await (await call(fakes, "")).json()).toEqual({ data: [], nextCursor: null });
  });

  it("gives core the caller from the key, and only the fields that were sent", async () => {
    const fakes = makeFakes();
    await call(fakes, "");
    expect(fakes.lists).toEqual([{ caller: READER, input: {} }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("gives core every filter, with the times as dates and the limit as a number", async () => {
    const fakes = makeFakes();
    await call(
      fakes,
      "?limit=25&cursor=abc_-123&status=pending&kind=domain_change&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00.123Z",
    );
    expect(fakes.lists[0]?.input).toEqual({
      limit: 25,
      cursor: "abc_-123",
      status: "pending",
      kind: "domain_change",
      since: new Date("2026-12-20T00:00:00.000Z"),
      until: new Date("2026-12-23T00:00:00.123Z"),
    });
  });

  it.each(["pending", "approved", "rejected"])("accepts the status %s", async (status) => {
    const fakes = makeFakes();
    expect((await call(fakes, `?status=${status}`)).status).toBe(200);
    expect(fakes.lists[0]?.input).toEqual({ status });
  });

  it.each([
    "broadcast_send",
    "release_hold",
    "contact_import",
    "delete_data",
    "merge_data",
    "domain_change",
  ])("accepts the kind %s", async (kind) => {
    const fakes = makeFakes();
    expect((await call(fakes, `?kind=${kind}`)).status).toBe(200);
    expect(fakes.lists[0]?.input).toEqual({ kind });
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no Authorization header, and asks for no key check", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "", { auth: null });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        error: { code: "invalid_key", field: "Authorization" },
      });
      expect(fakes.authenticated).toEqual([]);
      expect(fakes.lists).toEqual([]);
    });

    it("answers 401 for a key we do not know", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "", { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(response.status).toBe(401);
      expect(fakes.lists).toEqual([]);
    });

    it("answers 403 missing_scope for a key that may not read approvals, and does not look at the query", async () => {
      const fakes = makeFakes({ caller: OTHER_SCOPES });
      const response = await call(fakes, "?nonsense=1&limit=abc");
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_SCOPE);
      expect(fakes.lists).toEqual([]);
    });
  });

  describe("the query", () => {
    it.each([
      ["a name we do not know", "?page=2", "page"],
      ["a limit with letters", "?limit=abc", "limit"],
      ["a limit with a decimal point", "?limit=2.5", "limit"],
      ["an empty limit", "?limit=", "limit"],
      ["a status we do not know", "?status=open", "status"],
      ["a status in capitals", "?status=PENDING", "status"],
      ["an empty status", "?status=", "status"],
      ["a kind we do not know", "?kind=send_everything", "kind"],
      ["a kind in capitals", "?kind=Broadcast_Send", "kind"],
      ["an empty kind", "?kind=", "kind"],
      ["a cursor that is too long", `?cursor=${"A".repeat(201)}`, "cursor"],
      ["a time without a zone", "?since=2026-12-22T09:00:00", "since"],
      ["a day that does not exist", "?until=2026-02-30T09:00:00Z", "until"],
      ["a name that comes twice", "?status=pending&status=approved", "status"],
    ])("answers 400 invalid_request for %s, naming the field", async (_name, query, field) => {
      const fakes = makeFakes();
      const response = await call(fakes, query);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
      expect(fakes.lists).toEqual([]);
    });
  });

  describe("what core says", () => {
    it.each([
      ["invalid_limit", "limit"],
      ["invalid_cursor", "cursor"],
    ] as const)("passes %s through as 400, with its field", async (code, field) => {
      const fakes = makeFakes({
        listApprovals: async () => ({
          ok: false,
          error: { code, message: "Example message.", field },
        }),
      });
      const response = await call(fakes, "");
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: { code, message: "Example message.", field },
      });
    });
  });

  it.each(["POST", "PUT", "DELETE", "PATCH"])(
    "answers 405 for %s, saying GET is allowed",
    async (method) => {
      const fakes = makeFakes();
      const response = await call(fakes, "", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(fakes.lists).toEqual([]);
    },
  );
});

describe("GET /v1/approvals/{id}", () => {
  it("answers 200 with the request, with dates as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/${APPROVAL_ID}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(approvalJson);
  });

  it("gives core the caller from the key and the ID from the path", async () => {
    const fakes = makeFakes();
    await call(fakes, `/${APPROVAL_ID}`);
    expect(fakes.gets).toEqual([{ caller: READER, input: { approvalId: APPROVAL_ID } }]);
  });

  it("answers 404 approval_not_found when core says so", async () => {
    const fakes = makeFakes({
      getApproval: async () => ({
        ok: false,
        error: { ...NOT_FOUND.error, code: "approval_not_found" as const },
      }),
    });
    const response = await call(fakes, `/${APPROVAL_ID}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
  });

  it.each([
    ["an ID of another kind", "key_abcdefghijklmnopqrstuvwx"],
    ["an ID that is too short", "apr_abc"],
    ["an ID that is too long", "apr_abcdefghijklmnopqrstuvwxy"],
    ["an ID with a bad character", "apr_abcdefghijklmnopqrstuv-x"],
    ["text in front of the ID", "xapr_abcdefghijklmnopqrstuvwx"],
    ["a word and not an ID", "latest"],
  ])("answers 404 approval_not_found for %s, without asking core", async (_name, id) => {
    const fakes = makeFakes();
    const response = await call(fakes, `/${id}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect(fakes.gets).toEqual([]);
  });

  it("answers 401 with no Authorization header, and 403 missing_scope even for a bad ID", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, `/${APPROVAL_ID}`, { auth: null })).status).toBe(401);
    const noScope = makeFakes({ caller: OTHER_SCOPES });
    for (const id of [APPROVAL_ID, "nonsense"]) {
      const response = await call(noScope, `/${id}`);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_SCOPE);
    }
    expect(noScope.gets).toEqual([]);
  });

  it.each(["POST", "PUT", "DELETE", "PATCH"])(
    "gives the no-such-route answer for %s: no route can change a request",
    async (method) => {
      const fakes = makeFakes();
      const response = await call(fakes, `/${APPROVAL_ID}`, { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
      expect(fakes.gets).toEqual([]);
    },
  );

  it("has no route to decide a request, for a key with every read scope", async () => {
    const fakes = makeFakes();
    for (const method of ["POST", "PUT", "PATCH"]) {
      const response = await call(fakes, `/${APPROVAL_ID}/decide`, { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
    }
    expect(fakes.gets).toEqual([]);
    expect(fakes.lists).toEqual([]);
  });

  // Changed on purpose (D-140, approved by Mridu). `approve` and `reject` are now routes, but only
  // for a signed-in person. A key is a caller that has no sign-in cookie, so it is refused with
  // `not_signed_in`, whatever its scopes. Core is not reached, and the key is not even looked up.
  it.each(["approve", "reject"])(
    "gives a key with every read scope 401 not_signed_in on %s, and reads nothing",
    async (verb) => {
      const fakes = makeFakes();
      const people: Request[] = [];
      fakes.deps.authenticatePerson = async (request) => {
        people.push(request);
        return { ok: false, error: { code: "not_signed_in", message: "Sign in to do this." } };
      };
      const response = await call(fakes, `/${APPROVAL_ID}/${verb}`, {
        method: "POST",
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "not_signed_in" } });
      expect(people).toHaveLength(1);
      expect(fakes.authenticated).toEqual([]);
      for (const method of ["PUT", "PATCH", "DELETE"]) {
        const other = await call(fakes, `/${APPROVAL_ID}/${verb}`, { method });
        expect(other.status).toBe(405);
        expect(other.headers.get("allow")).toBe("POST");
      }
      expect(fakes.gets).toEqual([]);
      expect(fakes.lists).toEqual([]);
    },
  );
});
