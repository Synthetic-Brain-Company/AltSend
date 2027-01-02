import type {
  AuthenticateResult,
  KeyCaller,
  KeyRead,
  ListKeysInput,
  ListKeysResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/keys route, with every dependency faked (D-067).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["keys:read"],
};
const OTHER_SCOPES: KeyCaller = {
  ...READER,
  scopes: ["emails:read", "contacts:read", "domains:read"],
};
const MISSING_SCOPE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read API keys. Use a key with the keys:read scope.",
  },
};

const entry: KeyRead = {
  id: "key_abcdefghijklmnopqrstuvwx",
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
const entryJson = {
  id: "key_abcdefghijklmnopqrstuvwx",
  name: "Example key",
  last4: "ab12",
  scopes: ["emails:read"],
  createdAt: "2026-12-22T09:00:09.000Z",
  revokedAt: null,
  pausedAt: null,
  approvalMode: "pending_approval",
  dailyWriteLimit: null,
  expiresAt: null,
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  lists: { caller: KeyCaller; input: ListKeysInput }[];
};

function makeFakes(options: { caller?: KeyCaller; listKeys?: AppDeps["listKeys"] } = {}): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], lists: [] };
  const caller = options.caller ?? READER;
  const never = (what: string) => async () => {
    throw new Error(`The key list must not ${what}.`);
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
    listApprovals: async () => {
      throw new Error("This test must not list approval requests.");
    },
    getApproval: async () => {
      throw new Error("This test must not read an approval request.");
    },
    addDomain: async () => {
      throw new Error("This test must not add a domain.");
    },
    verifyDomain: async () => {
      throw new Error("This test must not verify a domain.");
    },
    removeDomain: async () => {
      throw new Error("This test must not remove a domain.");
    },
    getDomainRecords: async () => {
      throw new Error("This test must not read domain records.");
    },
    createBroadcast: async () => {
      throw new Error("This test must not make a broadcast.");
    },
    importContacts: async () => {
      throw new Error("This test must not import contacts.");
    },
    deleteContact: async () => {
      throw new Error("This test must not delete a contact.");
    },
    createList: async () => {
      throw new Error("This test must not make a list.");
    },
    listLists: async () => {
      throw new Error("This test must not list lists.");
    },
    getList: async () => {
      throw new Error("This test must not read a list.");
    },
    renameList: async () => {
      throw new Error("This test must not rename a list.");
    },
    deleteList: async () => {
      throw new Error("This test must not delete a list.");
    },
    deleteTemplate: async () => {
      throw new Error("This test must not call deleteTemplate.");
    },
    pullBackSendTime: async () => {
      throw new Error("This test must not call pullBackSendTime.");
    },
    mergeContacts: async () => {
      throw new Error("This test must not call mergeContacts.");
    },
    deleteSegment: async () => {
      throw new Error("This test must not call deleteSegment.");
    },
    addListContacts: async () => {
      throw new Error("This test must not add contacts to a list.");
    },
    removeListContact: async () => {
      throw new Error("This test must not remove a contact from a list.");
    },
    listListContacts: async () => {
      throw new Error("This test must not list the contacts of a list.");
    },
    getUsage: async () => {
      throw new Error("This test must not read usage.");
    },
    sendBroadcast: async () => {
      throw new Error("This test must not send a broadcast.");
    },
    enqueueMarketing: async () => {
      throw new Error("This test must not queue marketing mail.");
    },
    getBroadcastResults: async () => {
      throw new Error("This test must not read broadcast results.");
    },
    blockAddress: async () => {
      throw new Error("This test must not block an address.");
    },
    unsubscribeContact: async () => {
      throw new Error("This test must not unsubscribe a contact.");
    },
    blockAddresses: async () => {
      throw new Error("This test must not block addresses.");
    },
    unsubscribeContacts: async () => {
      throw new Error("This test must not unsubscribe contacts.");
    },
    createSender: async () => {
      throw new Error("This test must not make a sender.");
    },
    renameSender: async () => {
      throw new Error("This test must not rename a sender.");
    },
    deleteSender: async () => {
      throw new Error("This test must not remove a sender.");
    },
    withdrawApproval: async () => {
      throw new Error("The route should not call withdrawApproval.");
    },
    cancelBroadcast: async () => {
      throw new Error("The route should not call cancelBroadcast.");
    },
    duplicateBroadcast: async () => {
      throw new Error("The route should not call duplicateBroadcast.");
    },
    previewBroadcast: async () => {
      throw new Error("The route should not call previewBroadcast.");
    },
    listContactLists: async () => {
      throw new Error("The route should not call listContactLists.");
    },
    listBroadcasts: async () => {
      throw new Error("This test must not list broadcasts.");
    },
    getBroadcast: async () => {
      throw new Error("This test must not read a broadcast.");
    },
    updateBroadcast: async () => {
      throw new Error("This test must not change a broadcast.");
    },
    discardBroadcast: async () => {
      throw new Error("This test must not discard a broadcast.");
    },
    requestBroadcastSend: async () => {
      throw new Error("This test must not ask for a broadcast send.");
    },
    createKey: async () => {
      throw new Error("This test must not make a key.");
    },
    revokeKey: async () => {
      throw new Error("This test must not revoke a key.");
    },
    pauseKey: async () => {
      throw new Error("This test must not pause a key.");
    },
    rotateKey: async () => {
      throw new Error("The route should not call rotateKey.");
    },
    changeKey: async () => {
      throw new Error("The route should not call changeKey.");
    },
    listKeys:
      options.listKeys ??
      (async (who, input): Promise<ListKeysResult> => {
        fakes.lists.push({ caller: who, input });
        return { ok: true, keys: [entry], nextCursor: "next-cursor_1" };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, query = "", init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(`/v1/keys${query}`, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/keys", () => {
  it("answers 200 with the page, with dates as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: [entryJson], nextCursor: "next-cursor_1" });
  });

  it("answers an empty page and a null cursor at the end of the list", async () => {
    const fakes = makeFakes({
      listKeys: async () => ({ ok: true, keys: [], nextCursor: null }),
    });
    expect(await (await call(fakes)).json()).toEqual({ data: [], nextCursor: null });
  });

  it("gives core the caller from the key, and only the fields that were sent", async () => {
    const fakes = makeFakes();
    await call(fakes);
    expect(fakes.lists).toEqual([{ caller: READER, input: {} }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("gives core the limit as a number, and the rest as they are", async () => {
    const fakes = makeFakes();
    await call(fakes, "?limit=25&cursor=abc_-123&status=revoked");
    expect(fakes.lists[0]?.input).toEqual({
      limit: 25,
      cursor: "abc_-123",
      status: "revoked",
    });
  });

  it.each(["0", "101", "0007"])("leaves the range of the limit %s to core", async (limit) => {
    const fakes = makeFakes();
    expect((await call(fakes, `?limit=${limit}`)).status).toBe(200);
    expect(fakes.lists[0]?.input).toEqual({ limit: Number(limit) });
  });

  it.each(["active", "revoked"])("accepts the status %s", async (status) => {
    const fakes = makeFakes();
    expect((await call(fakes, `?status=${status}`)).status).toBe(200);
    expect(fakes.lists[0]?.input).toEqual({ status });
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no Authorization header, and asks for no key check", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "", { auth: null });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: {
          code: "invalid_key",
          message: "Send your API key in the Authorization header, as: Bearer <key>.",
          field: "Authorization",
        },
      });
      expect(fakes.authenticated).toEqual([]);
      expect(fakes.lists).toEqual([]);
    });

    it.each(["Basic abc", "Bearer", "Bearer a b", SECRET])(
      "answers 401 for the header %j",
      async (header) => {
        const fakes = makeFakes();
        expect((await call(fakes, "", { auth: header })).status).toBe(401);
        expect(fakes.lists).toEqual([]);
      },
    );

    it("answers 401 for a key we do not know", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "", { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(response.status).toBe(401);
      expect(fakes.lists).toEqual([]);
    });

    it("answers 403 missing_scope for a key that may not read API keys, and does not look at the query", async () => {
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
      ["a limit with an exponent", "?limit=1e1", "limit"],
      ["an empty limit", "?limit=", "limit"],
      ["a status we do not know", "?status=deleted", "status"],
      ["a status in capitals", "?status=ACTIVE", "status"],
      ["an empty status", "?status=", "status"],
      ["a cursor that is too long", `?cursor=${"A".repeat(201)}`, "cursor"],
      ["a name that comes twice", "?status=active&status=revoked", "status"],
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
        listKeys: async () => ({
          ok: false,
          error: { code, message: "Example message.", field },
        }),
      });
      const response = await call(fakes);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: { code, message: "Example message.", field },
      });
    });
  });

  it.each(["PUT", "DELETE", "PATCH"])(
    "answers 405 for %s, saying GET and POST are allowed",
    async (method) => {
      const fakes = makeFakes();
      const response = await call(fakes, "", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
      expect(fakes.lists).toEqual([]);
    },
  );
});
