import type {
  AuthenticateResult,
  EventView,
  KeyCaller,
  SearchEventsInput,
  SearchEventsResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The opens and clicks in GET /v1/events (D-136), with every dependency faked.
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const MESSAGE = "msg_abcdefghijklmnopqrstuvwx";

const event: EventView = {
  id: "evt_abcdefghijklmnopqrstuvwx",
  messageId: MESSAGE,
  type: "delivered",
  occurredAt: new Date("2026-12-22T09:00:09.000Z"),
  likelyMachine: false,
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  searches: { caller: KeyCaller; input: SearchEventsInput }[];
};

function makeFakes(
  options: { caller?: KeyCaller; searchEvents?: AppDeps["searchEvents"] } = {},
): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], searches: [] };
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
      throw new Error("The event search must not send.");
    },
    enqueue: async () => {
      throw new Error("The event search must not queue.");
    },
    upsertContact: async () => {
      throw new Error("The event search must not write contacts.");
    },
    changeContactDetails: async () => {
      throw new Error("The event search must not call changeContactDetails.");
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
      throw new Error("The event search must not read an email.");
    },
    list: async () => {
      throw new Error("The event search must not list emails.");
    },
    listContacts: async () => {
      throw new Error("The event search must not list contacts.");
    },
    getContact: async () => {
      throw new Error("The event search must not read a contact.");
    },
    listDomains: async () => {
      throw new Error("The event search must not list domains.");
    },
    getDomain: async () => {
      throw new Error("The event search must not read a domain.");
    },
    getStats: async () => {
      throw new Error("The event search must not read stats.");
    },
    listSuppressions: async () => {
      throw new Error("The event search must not list suppressions.");
    },
    getStreams: async () => {
      throw new Error("The event search must not read streams.");
    },
    listSenders: async () => {
      throw new Error("The event search must not list senders.");
    },
    readActivity: async () => {
      throw new Error("The event search must not read the activity log.");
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
      throw new Error("The event search must not list keys.");
    },
    listConsents: async () => {
      throw new Error("The event search must not list consent records.");
    },
    listPauses: async () => {
      throw new Error("The event search must not list pauses.");
    },
    getSender: async () => {
      throw new Error("The event search must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error("The event search must not read a suppression.");
    },
    getKey: async () => {
      throw new Error("The event search must not read a key.");
    },
    getPause: async () => {
      throw new Error("The event search must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("The event search must not read an event.");
    },
    getActivityEntry: async () => {
      throw new Error("The event search must not read an activity entry.");
    },
    searchEvents:
      options.searchEvents ??
      (async (who, input): Promise<SearchEventsResult> => {
        fakes.searches.push({ caller: who, input });
        return { ok: true, events: [event], nextCursor: "next-cursor_1" };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, query = "", init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(`/v1/events${query}`, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/events with opens and clicks", () => {
  it.each(["opened", "clicked"])("accepts the type %s and gives it to core", async (type) => {
    const fakes = makeFakes();
    expect((await call(fakes, `?type=${type}`)).status).toBe(200);
    expect(fakes.searches[0]?.input).toEqual({ type });
  });

  it("gives core likelyMachine true as a true value", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, "?likelyMachine=true")).status).toBe(200);
    expect(fakes.searches[0]?.input).toEqual({ likelyMachine: true });
  });

  it("gives core likelyMachine false as a false value, and not as no filter", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, "?likelyMachine=false")).status).toBe(200);
    expect(fakes.searches[0]?.input).toEqual({ likelyMachine: false });
  });

  it("gives core no likelyMachine when it is not in the query", async () => {
    const fakes = makeFakes();
    await call(fakes, "?type=opened");
    expect(fakes.searches[0]?.input).not.toHaveProperty("likelyMachine");
  });

  it("works with the other filters", async () => {
    const fakes = makeFakes();
    await call(fakes, `?type=clicked&likelyMachine=false&messageId=${MESSAGE}&limit=5`);
    expect(fakes.searches[0]?.input).toEqual({
      type: "clicked",
      likelyMachine: false,
      messageId: MESSAGE,
      limit: 5,
    });
  });

  it.each([
    ["an upper case value", "?likelyMachine=TRUE"],
    ["the word yes", "?likelyMachine=yes"],
    ["the number 1", "?likelyMachine=1"],
    ["an empty value", "?likelyMachine="],
    ["a value that comes twice", "?likelyMachine=true&likelyMachine=false"],
  ])("answers 400 invalid_request for %s, naming the field", async (_name, query) => {
    const fakes = makeFakes();
    const response = await call(fakes, query);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", field: "likelyMachine" },
    });
    expect(fakes.searches).toEqual([]);
  });

  it("shows the flag, as a true or false value, in each event", async () => {
    const fakes = makeFakes({
      searchEvents: async () => ({
        ok: true,
        events: [
          { ...event, type: "opened", likelyMachine: true },
          { ...event, id: "evt_bbbbbbbbbbbbbbbbbbbbbbbb", type: "clicked", likelyMachine: false },
        ],
        nextCursor: null,
      }),
    });
    const body = (await (await call(fakes)).json()) as {
      data: { type: string; likelyMachine: boolean }[];
    };
    expect(body.data.map((row) => [row.type, row.likelyMachine])).toEqual([
      ["opened", true],
      ["clicked", false],
    ]);
  });
});
