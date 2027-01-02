import type {
  AuthenticateResult,
  ContactRead,
  GetContactResult,
  KeyCaller,
  ListContactsInput,
  ListContactsResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/contacts and GET /v1/contacts/{id} routes, with every dependency faked (D-059).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["contacts:read"],
};
const WRITER_ONLY: KeyCaller = { ...READER, scopes: ["contacts:write", "emails:read"] };
const GOOD_ID = "ctc_abcdefghijklmnopqrstuvwx";

const contact: ContactRead = {
  id: GOOD_ID,
  email: "person@example.org",
  subscriptionStatus: "subscribed",
  firstName: null,
  lastName: null,
  attributes: {},
  createdAt: new Date("2026-12-22T09:00:00.000Z"),
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  lists: { caller: KeyCaller; input: ListContactsInput }[];
  gets: { caller: KeyCaller; contactId: string }[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    listContacts?: AppDeps["listContacts"];
    getContact?: AppDeps["getContact"];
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
      throw new Error("The contact reads must not send.");
    },
    enqueue: async () => {
      throw new Error("The contact reads must not queue.");
    },
    upsertContact: async () => {
      throw new Error("The contact reads must not write contacts.");
    },
    changeContactDetails: async () => {
      throw new Error("The contact reads must not call changeContactDetails.");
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
      throw new Error("The contact reads must not read an email.");
    },
    list: async () => {
      throw new Error("The contact reads must not list emails.");
    },
    searchEvents: async () => {
      throw new Error("The contact reads must not search events.");
    },
    listDomains: async () => {
      throw new Error("The contact reads must not list domains.");
    },
    getDomain: async () => {
      throw new Error("The contact reads must not read a domain.");
    },
    getStats: async () => {
      throw new Error("The contact reads must not read stats.");
    },
    listSuppressions: async () => {
      throw new Error("The contact reads must not list suppressions.");
    },
    getStreams: async () => {
      throw new Error("The contact reads must not read streams.");
    },
    listSenders: async () => {
      throw new Error("The contact reads must not list senders.");
    },
    readActivity: async () => {
      throw new Error("The contact reads must not read the activity log.");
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
      throw new Error("The contact reads must not list keys.");
    },
    listConsents: async () => {
      throw new Error("The contact reads must not list consent records.");
    },
    listPauses: async () => {
      throw new Error("The contact reads must not list pauses.");
    },
    getSender: async () => {
      throw new Error("The contact reads must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error("The contact reads must not read a suppression.");
    },
    getKey: async () => {
      throw new Error("The contact reads must not read a key.");
    },
    getPause: async () => {
      throw new Error("The contact reads must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("The contact reads must not read an event.");
    },
    getActivityEntry: async () => {
      throw new Error("The contact reads must not read an activity entry.");
    },
    listContacts:
      options.listContacts ??
      (async (who, input): Promise<ListContactsResult> => {
        fakes.lists.push({ caller: who, input });
        return { ok: true, contacts: [contact], nextCursor: "next-cursor_1" };
      }),
    getContact:
      options.getContact ??
      (async (who, input): Promise<GetContactResult> => {
        fakes.gets.push({ caller: who, contactId: input.contactId });
        return { ok: true, contact };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, path: string, init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(path, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

const WIRE_CONTACT = {
  id: GOOD_ID,
  email: "person@example.org",
  subscriptionStatus: "subscribed",
  firstName: null,
  lastName: null,
  attributes: {},
  createdAt: "2026-12-22T09:00:00.000Z",
};

describe("GET /v1/contacts", () => {
  it("answers 200 with the page, with dates as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/contacts");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: [WIRE_CONTACT], nextCursor: "next-cursor_1" });
  });

  it("answers an empty page and a null cursor at the end of the list", async () => {
    const fakes = makeFakes({
      listContacts: async () => ({ ok: true, contacts: [], nextCursor: null }),
    });
    const response = await call(fakes, "/v1/contacts");
    expect(await response.json()).toEqual({ data: [], nextCursor: null });
  });

  it("gives core the caller from the key, and only the fields that were sent", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/contacts");
    expect(fakes.lists).toEqual([{ caller: READER, input: {} }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("gives core the limit as a number, and the cursor and the filter as they are", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/contacts?limit=25&cursor=abc_-123&subscriptionStatus=unsubscribed");
    expect(fakes.lists[0]?.input).toEqual({
      limit: 25,
      cursor: "abc_-123",
      subscriptionStatus: "unsubscribed",
    });
  });

  it.each(["0", "101", "0007"])("leaves the range of the limit %s to core", async (limit) => {
    const fakes = makeFakes();
    expect((await call(fakes, `/v1/contacts?limit=${limit}`)).status).toBe(200);
    expect(fakes.lists[0]?.input).toEqual({ limit: Number(limit) });
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no Authorization header, and asks for no key check", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "/v1/contacts", { auth: null });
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
        expect((await call(fakes, "/v1/contacts", { auth: header })).status).toBe(401);
        expect(fakes.lists).toEqual([]);
      },
    );

    it("answers 401 for a key we do not know", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "/v1/contacts", { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(response.status).toBe(401);
      expect(fakes.lists).toEqual([]);
    });

    it("answers 403 missing_scope for a key that may not read contacts, and does not look at the query", async () => {
      const fakes = makeFakes({ caller: WRITER_ONLY });
      const response = await call(fakes, "/v1/contacts?nonsense=1&limit=abc");
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: {
          code: "missing_scope",
          message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
        },
      });
      expect(fakes.lists).toEqual([]);
    });
  });

  describe("the query", () => {
    it.each([
      ["a name we do not know", "?page=2", "page"],
      ["a limit with letters", "?limit=abc", "limit"],
      ["a limit with a decimal point", "?limit=2.5", "limit"],
      ["a limit with an exponent", "?limit=1e1", "limit"],
      ["a limit with a minus sign", "?limit=-1", "limit"],
      ["an empty limit", "?limit=", "limit"],
      ["a limit with too many digits", "?limit=12345", "limit"],
      ["a status we do not know", "?subscriptionStatus=opened", "subscriptionStatus"],
      ["the email filter, which does not exist", "?email=person%40example.org", "email"],
      ["a cursor that is too long", `?cursor=${"A".repeat(201)}`, "cursor"],
      ["a name that comes twice", "?limit=1&limit=2", "limit"],
    ])("answers 400 invalid_request for %s, naming the field", async (_name, query, field) => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/contacts${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
      expect(fakes.lists).toEqual([]);
    });

    it("accepts every subscription status", async () => {
      for (const status of ["never_subscribed", "subscribed", "unsubscribed"]) {
        const fakes = makeFakes();
        expect((await call(fakes, `/v1/contacts?subscriptionStatus=${status}`)).status).toBe(200);
      }
    });
  });

  describe("what core says", () => {
    it.each([
      ["invalid_limit", "limit"],
      ["invalid_cursor", "cursor"],
    ] as const)("passes %s through as 400, with its field", async (code, field) => {
      const fakes = makeFakes({
        listContacts: async () => ({
          ok: false,
          error: { code, message: "Example message.", field },
        }),
      });
      const response = await call(fakes, "/v1/contacts");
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
      const response = await call(fakes, "/v1/contacts", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
      expect(fakes.lists).toEqual([]);
    },
  );
});

describe("GET /v1/contacts/{id}", () => {
  it("answers 200 with the contact, with the date as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/contacts/${GOOD_ID}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(WIRE_CONTACT);
  });

  it("gives core the caller from the key and the ID from the path", async () => {
    const fakes = makeFakes();
    await call(fakes, `/v1/contacts/${GOOD_ID}`);
    expect(fakes.gets).toEqual([{ caller: READER, contactId: GOOD_ID }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("answers 401 with no key, and asks core for nothing", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/contacts/${GOOD_ID}`, { auth: null });
    expect(response.status).toBe(401);
    expect(fakes.gets).toEqual([]);
  });

  it("answers 403 missing_scope for a key that may not read contacts, even for an ID that cannot be ours", async () => {
    for (const id of [GOOD_ID, "person@example.org"]) {
      const fakes = makeFakes({ caller: WRITER_ONLY });
      const response = await call(fakes, `/v1/contacts/${encodeURIComponent(id)}`);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
      expect(fakes.gets).toEqual([]);
    }
  });

  it.each([
    "person%40example.org",
    "ctc_short",
    "msg_abcdefghijklmnopqrstuvwx",
    `${GOOD_ID}x`,
    `x${GOOD_ID}`,
    "ctc_abcdefghijklmnopqrstuv%20x",
  ])("answers 404 contact_not_found for the ID %s, with no call to core", async (id) => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/contacts/${id}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      },
    });
    expect(fakes.gets).toEqual([]);
  });

  it("passes contact_not_found from core through as 404", async () => {
    const fakes = makeFakes({
      getContact: async () => ({
        ok: false,
        error: { code: "contact_not_found", message: "Example message.", field: "id" },
      }),
    });
    const response = await call(fakes, `/v1/contacts/${GOOD_ID}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "contact_not_found", message: "Example message.", field: "id" },
    });
  });

  it("answers 404 not_found for another method on this path, as before", async () => {
    const fakes = makeFakes();
    for (const method of ["POST", "PUT"]) {
      const response = await call(fakes, `/v1/contacts/${GOOD_ID}`, { method });
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("not_found");
    }
    expect(fakes.gets).toEqual([]);
  });

  it("answers 404 not_found for a deeper path", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/contacts/${GOOD_ID}/events`);
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
});
