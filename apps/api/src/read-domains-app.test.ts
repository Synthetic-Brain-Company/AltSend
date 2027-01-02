import type {
  AuthenticateResult,
  DomainRead,
  GetDomainResult,
  KeyCaller,
  ListDomainsInput,
  ListDomainsResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/domains and GET /v1/domains/{id} routes, with every dependency faked (D-061).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["domains:read"],
};
const OTHER_SCOPES: KeyCaller = { ...READER, scopes: ["emails:read", "contacts:read"] };
const DOMAIN_ID = "dom_abcdefghijklmnopqrstuvwx";

const domain: DomainRead = {
  id: DOMAIN_ID,
  name: "mail.example.com",
  status: "verified",
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
};
const domainJson = {
  id: DOMAIN_ID,
  name: "mail.example.com",
  status: "verified",
  createdAt: "2026-12-22T09:00:09.000Z",
};
const MISSING_SCOPE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read domains. Use a key with the domains:read scope.",
  },
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  lists: { caller: KeyCaller; input: ListDomainsInput }[];
  gets: { caller: KeyCaller; input: { domainId: string } }[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    listDomains?: AppDeps["listDomains"];
    getDomain?: AppDeps["getDomain"];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    authenticated: [],
    lists: [],
    gets: [],
  };
  const caller = options.caller ?? READER;
  fakes.deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret): Promise<AuthenticateResult> => {
      fakes.authenticated.push(secret);
      return secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } };
    },
    send: async () => {
      throw new Error("The domain reads must not send.");
    },
    enqueue: async () => {
      throw new Error("The domain reads must not queue.");
    },
    upsertContact: async () => {
      throw new Error("The domain reads must not write contacts.");
    },
    changeContactDetails: async () => {
      throw new Error("The domain reads must not call changeContactDetails.");
    },
    createTemplate: async () => {
      throw new Error("The route should not call createTemplate.");
    },
    listTemplates: async () => {
      throw new Error("The route should not call listTemplates.");
    },
    getTemplate: async () => {
      throw new Error("The route should not call getTemplate.");
    },
    previewTemplate: async () => {
      throw new Error("The route should not call previewTemplate.");
    },
    authenticatePerson: async () => {
      throw new Error("The route should not call authenticatePerson.");
    },
    approveApproval: async () => {
      throw new Error("The route should not call approveApproval.");
    },
    rejectApproval: async () => {
      throw new Error("The route should not call rejectApproval.");
    },
    liftPause: async () => {
      throw new Error("The route should not call liftPause.");
    },
    listTeamMembers: async () => {
      throw new Error("The route should not call listTeamMembers.");
    },
    changeMemberRole: async () => {
      throw new Error("The route should not call changeMemberRole.");
    },
    removeMember: async () => {
      throw new Error("The route should not call removeMember.");
    },
    inviteMember: async () => {
      throw new Error("The route should not call inviteMember.");
    },
    listInvites: async () => {
      throw new Error("The route should not call listInvites.");
    },
    revokeInvite: async () => {
      throw new Error("The route should not call revokeInvite.");
    },
    acceptInvite: async () => {
      throw new Error("The route should not call acceptInvite.");
    },
    listMyAccounts: async () => {
      throw new Error("The route should not call listMyAccounts.");
    },
    updateTemplate: async () => {
      throw new Error("The route should not call updateTemplate.");
    },
    createSegment: async () => {
      throw new Error("The route should not call createSegment.");
    },
    listSegments: async () => {
      throw new Error("The route should not call listSegments.");
    },
    getSegment: async () => {
      throw new Error("The route should not call getSegment.");
    },
    updateSegment: async () => {
      throw new Error("The route should not call updateSegment.");
    },
    scheduleBroadcast: async () => {
      throw new Error("The route should not call scheduleBroadcast.");
    },
    getAccount: async () => {
      throw new Error("The route should not call getAccount.");
    },
    getLimits: async () => {
      throw new Error("The route should not call getLimits.");
    },
    getSending: async () => {
      throw new Error("The route should not call getSending.");
    },
    deleteTemplate: async () => {
      throw new Error("The route should not call deleteTemplate.");
    },
    pullBackSendTime: async () => {
      throw new Error("The route should not call pullBackSendTime.");
    },
    mergeContacts: async () => {
      throw new Error("The route should not call mergeContacts.");
    },
    deleteSegment: async () => {
      throw new Error("The route should not call deleteSegment.");
    },
    countSegment: async () => {
      throw new Error("The route should not call countSegment.");
    },
    get: async () => {
      throw new Error("The domain reads must not read an email.");
    },
    list: async () => {
      throw new Error("The domain reads must not list emails.");
    },
    listContacts: async () => {
      throw new Error("The domain reads must not list contacts.");
    },
    getContact: async () => {
      throw new Error("The domain reads must not read a contact.");
    },
    searchEvents: async () => {
      throw new Error("The domain reads must not search events.");
    },
    listDomains:
      options.listDomains ??
      (async (who, input): Promise<ListDomainsResult> => {
        fakes.lists.push({ caller: who, input });
        return { ok: true, domains: [domain], nextCursor: "next-cursor_1" };
      }),
    getStats: async () => {
      throw new Error("The domain reads must not read stats.");
    },
    listSuppressions: async () => {
      throw new Error("The domain reads must not list suppressions.");
    },
    getStreams: async () => {
      throw new Error("The domain reads must not read streams.");
    },
    listSenders: async () => {
      throw new Error("The domain reads must not list senders.");
    },
    readActivity: async () => {
      throw new Error("The domain reads must not read the activity log.");
    },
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
    listKeys: async () => {
      throw new Error("The domain reads must not list keys.");
    },
    listConsents: async () => {
      throw new Error("The domain reads must not list consent records.");
    },
    listPauses: async () => {
      throw new Error("The domain reads must not list pauses.");
    },
    getSender: async () => {
      throw new Error("The domain reads must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error("The domain reads must not read a suppression.");
    },
    getKey: async () => {
      throw new Error("The domain reads must not read a key.");
    },
    getPause: async () => {
      throw new Error("The domain reads must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("The domain reads must not read an event.");
    },
    getActivityEntry: async () => {
      throw new Error("The domain reads must not read an activity entry.");
    },
    getDomain:
      options.getDomain ??
      (async (who, input): Promise<GetDomainResult> => {
        fakes.gets.push({ caller: who, input });
        return { ok: true, domain };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, path: string, init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(path, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/domains", () => {
  it("answers 200 with the page, with dates as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/domains");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: [domainJson], nextCursor: "next-cursor_1" });
  });

  it("answers an empty page and a null cursor at the end of the list", async () => {
    const fakes = makeFakes({
      listDomains: async () => ({ ok: true, domains: [], nextCursor: null }),
    });
    expect(await (await call(fakes, "/v1/domains")).json()).toEqual({
      data: [],
      nextCursor: null,
    });
  });

  it("gives core the caller from the key, and only the fields that were sent", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/domains");
    expect(fakes.lists).toEqual([{ caller: READER, input: {} }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("gives core the limit as a number, and the cursor and status as they are", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/domains?limit=25&cursor=abc_-123&status=pending");
    expect(fakes.lists[0]?.input).toEqual({ limit: 25, cursor: "abc_-123", status: "pending" });
  });

  it.each(["0", "101", "0007"])("leaves the range of the limit %s to core", async (limit) => {
    const fakes = makeFakes();
    expect((await call(fakes, `/v1/domains?limit=${limit}`)).status).toBe(200);
    expect(fakes.lists[0]?.input).toEqual({ limit: Number(limit) });
  });

  it.each(["pending", "verified", "failed"])("accepts the status %s", async (status) => {
    const fakes = makeFakes();
    expect((await call(fakes, `/v1/domains?status=${status}`)).status).toBe(200);
    expect(fakes.lists[0]?.input).toEqual({ status });
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no Authorization header, and asks for no key check", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "/v1/domains", { auth: null });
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
        expect((await call(fakes, "/v1/domains", { auth: header })).status).toBe(401);
        expect(fakes.lists).toEqual([]);
      },
    );

    it("answers 401 for a key we do not know", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "/v1/domains", { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(response.status).toBe(401);
      expect(fakes.lists).toEqual([]);
    });

    it("answers 403 missing_scope for a key that may not read domains, and does not look at the query", async () => {
      const fakes = makeFakes({ caller: OTHER_SCOPES });
      const response = await call(fakes, "/v1/domains?nonsense=1&limit=abc");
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
      ["a status in capitals", "?status=VERIFIED", "status"],
      ["a cursor that is too long", `?cursor=${"A".repeat(201)}`, "cursor"],
      ["a name that comes twice", "?status=pending&status=failed", "status"],
    ])("answers 400 invalid_request for %s, naming the field", async (_name, query, field) => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/domains${query}`);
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
        listDomains: async () => ({
          ok: false,
          error: { code, message: "Example message.", field },
        }),
      });
      const response = await call(fakes, "/v1/domains");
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
      const response = await call(fakes, "/v1/domains", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
      expect(fakes.lists).toEqual([]);
    },
  );
});

describe("GET /v1/domains/{id}", () => {
  it("answers 200 with the domain, with the date as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(domainJson);
  });

  it("gives core the caller from the key and the ID from the path", async () => {
    const fakes = makeFakes();
    await call(fakes, `/v1/domains/${DOMAIN_ID}`);
    expect(fakes.gets).toEqual([{ caller: READER, input: { domainId: DOMAIN_ID } }]);
  });

  it.each(["failed", "pending"] as const)("answers a domain that is %s", async (status) => {
    const fakes = makeFakes({
      getDomain: async () => ({ ok: true, domain: { ...domain, status } }),
    });
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`);
    expect(await response.json()).toEqual({ ...domainJson, status });
  });

  it("answers 404 domain_not_found when core says so", async () => {
    const fakes = makeFakes({
      getDomain: async () => ({
        ok: false,
        error: {
          code: "domain_not_found",
          message: "No domain with this ID. Check the ID and try again.",
          field: "id",
        },
      }),
    });
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "domain_not_found",
        message: "No domain with this ID. Check the ID and try again.",
        field: "id",
      },
    });
  });

  it.each([
    ["an ID of another kind", "ctc_abcdefghijklmnopqrstuvwx"],
    ["an ID that is too short", "dom_abc"],
    ["an ID that is too long", "dom_abcdefghijklmnopqrstuvwxy"],
    ["an ID with a bad character", "dom_abcdefghijklmnopqrstuv-x"],
    ["text in front of the ID", "xdom_abcdefghijklmnopqrstuvwx"],
    ["a name and not an ID", "mail.example.com"],
  ])("answers 404 domain_not_found for %s, without asking core", async (_name, id) => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/domains/${id}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "domain_not_found", field: "id" },
    });
    expect(fakes.gets).toEqual([]);
  });

  it("answers 401 with no key, and does not ask core", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`, { auth: null });
    expect(response.status).toBe(401);
    expect(fakes.gets).toEqual([]);
  });

  it("answers 403 missing_scope for a key that may not read domains, even for a bad ID", async () => {
    const fakes = makeFakes({ caller: OTHER_SCOPES });
    for (const id of [DOMAIN_ID, "nonsense"]) {
      const response = await call(fakes, `/v1/domains/${id}`);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_SCOPE);
    }
    expect(fakes.gets).toEqual([]);
  });

  it.each(["POST", "PUT", "PATCH"])(
    "gives the no-such-route answer for %s, as nothing else is on this path",
    async (method) => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`, { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
      expect(fakes.gets).toEqual([]);
    },
  );
});
