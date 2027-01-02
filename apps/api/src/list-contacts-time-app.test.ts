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

// The time range of GET /v1/contacts, with every dependency faked (D-080).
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

describe("GET /v1/contacts with a time range", () => {
  it("gives core the since and until times as dates", async () => {
    const fakes = makeFakes();
    const response = await call(
      fakes,
      "/v1/contacts?since=2026-12-20T00:00:00Z&until=2026-12-22T09:00:00.123Z",
    );
    expect(response.status).toBe(200);
    expect(fakes.lists).toEqual([
      {
        caller: READER,
        input: {
          since: new Date("2026-12-20T00:00:00.000Z"),
          until: new Date("2026-12-22T09:00:00.123Z"),
        },
      },
    ]);
  });

  it("gives core only the time that was sent", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/contacts?since=2026-12-20T00:00:00Z");
    await call(fakes, "/v1/contacts?until=2026-12-22T00:00:00Z");
    expect(fakes.lists.map((list) => list.input)).toEqual([
      { since: new Date("2026-12-20T00:00:00.000Z") },
      { until: new Date("2026-12-22T00:00:00.000Z") },
    ]);
  });

  it("gives core no time when none was sent", async () => {
    const fakes = makeFakes();
    await call(fakes, "/v1/contacts?subscriptionStatus=subscribed");
    expect(fakes.lists[0]?.input).toEqual({ subscriptionStatus: "subscribed" });
  });

  it("works with the other filters and with a cursor", async () => {
    const fakes = makeFakes();
    await call(
      fakes,
      "/v1/contacts?limit=5&cursor=abc_-123&subscriptionStatus=unsubscribed&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z",
    );
    expect(fakes.lists[0]?.input).toEqual({
      limit: 5,
      cursor: "abc_-123",
      subscriptionStatus: "unsubscribed",
      since: new Date("2026-12-20T00:00:00.000Z"),
      until: new Date("2026-12-23T00:00:00.000Z"),
    });
  });

  it.each(["2026-12-22T09:00:00Z", "2026-12-22T09:00:00.1Z", "2026-12-22T09:00:00.12Z"])(
    "accepts the time %s",
    async (time) => {
      const fakes = makeFakes();
      expect((await call(fakes, `/v1/contacts?since=${time}`)).status).toBe(200);
      expect(fakes.lists[0]?.input.since).toEqual(new Date(time));
    },
  );

  it("accepts 29 February in a leap year", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, "/v1/contacts?since=2028-02-29T00:00:00Z")).status).toBe(200);
  });

  it.each([
    ["a time with no Z", "?since=2026-12-22T09:00:00", "since"],
    ["a time with an offset", "?since=2026-12-22T09:00:00%2B00:00", "since"],
    ["a time that is only a date", "?since=2026-12-22", "since"],
    ["a time with four digits after the point", "?until=2026-12-22T09:00:00.1234Z", "until"],
    ["a time that is not a moment", "?until=2026-13-45T09:00:00Z", "until"],
    ["a time of 24 hours", "?until=2026-12-22T24:00:00Z", "until"],
    ["a time of 60 minutes", "?until=2026-12-22T09:60:00Z", "until"],
    ["a time of 60 seconds", "?until=2026-12-22T09:00:60Z", "until"],
    ["a day that the month does not have", "?until=2026-02-30T09:00:00Z", "until"],
    ["a day that April does not have", "?since=2026-04-31T09:00:00Z", "since"],
    ["29 February in a year that is not a leap year", "?since=2026-02-29T00:00:00Z", "since"],
    ["month 00", "?since=2026-00-10T09:00:00Z", "since"],
    ["day 00", "?since=2026-12-00T09:00:00Z", "since"],
    ["an empty time", "?since=", "since"],
    ["words", "?until=yesterday", "until"],
    ["a time that comes twice", "?since=2026-12-22T09:00:00Z&since=2026-12-23T09:00:00Z", "since"],
  ])(
    "answers 400 invalid_request for %s, naming the field, without asking core",
    async (_name, query, field) => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/contacts${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
      expect(fakes.lists).toEqual([]);
    },
  );

  it("does not refuse a window where since is after until, and leaves that to core", async () => {
    const fakes = makeFakes();
    const response = await call(
      fakes,
      "/v1/contacts?since=2026-12-23T00:00:00Z&until=2026-12-22T00:00:00Z",
    );
    expect(response.status).toBe(200);
    expect(fakes.lists).toHaveLength(1);
  });

  it("still checks the scope before the time", async () => {
    const fakes = makeFakes({ caller: WRITER_ONLY });
    const response = await call(fakes, "/v1/contacts?since=nonsense");
    expect(response.status).toBe(403);
    expect(fakes.lists).toEqual([]);
  });
});
