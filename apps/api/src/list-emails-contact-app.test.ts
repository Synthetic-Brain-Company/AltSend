import type {
  AuthenticateResult,
  KeyCaller,
  ListMessagesInput,
  ListMessagesResult,
  MessageListItem,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The contact filter of GET /v1/emails, with every dependency faked (D-078).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const SENDER_ONLY: KeyCaller = { ...READER, scopes: ["emails:send"] };

const item: MessageListItem = {
  id: "msg_abcdefghijklmnopqrstuvwx",
  stream: "transactional",
  status: "delivered",
  from: "hello@verified.example.com",
  fromName: "Example Team",
  replyTo: null,
  tags: [],
  to: "person@example.org",
  subject: "Example subject",
  createdAt: new Date("2026-12-22T09:00:00.000Z"),
  sentAt: new Date("2026-12-22T09:00:05.000Z"),
  failureCode: null,
  broadcastId: null,
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  lists: { caller: KeyCaller; input: ListMessagesInput }[];
};

function makeFakes(options: { caller?: KeyCaller; list?: AppDeps["list"] } = {}): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], lists: [] };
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
      throw new Error("The list route must not send.");
    },
    enqueue: async () => {
      throw new Error("The list route must not queue.");
    },
    upsertContact: async () => {
      throw new Error("The list route must not write contacts.");
    },
    changeContactDetails: async () => {
      throw new Error("The list route must not call changeContactDetails.");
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
      throw new Error("The list route must not read one email.");
    },
    listContacts: async () => {
      throw new Error("The list route must not list contacts.");
    },
    getContact: async () => {
      throw new Error("The list route must not read a contact.");
    },
    searchEvents: async () => {
      throw new Error("The list route must not search events.");
    },
    listDomains: async () => {
      throw new Error("The list route must not list domains.");
    },
    getDomain: async () => {
      throw new Error("The list route must not read a domain.");
    },
    getStats: async () => {
      throw new Error("The list route must not read stats.");
    },
    listSuppressions: async () => {
      throw new Error("The list route must not list suppressions.");
    },
    getStreams: async () => {
      throw new Error("The list route must not read streams.");
    },
    listSenders: async () => {
      throw new Error("The list route must not list senders.");
    },
    readActivity: async () => {
      throw new Error("The list route must not read the activity log.");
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
      throw new Error("The list route must not list keys.");
    },
    listConsents: async () => {
      throw new Error("The list route must not list consent records.");
    },
    listPauses: async () => {
      throw new Error("The list route must not list pauses.");
    },
    getSender: async () => {
      throw new Error("The list route must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error("The list route must not read a suppression.");
    },
    getKey: async () => {
      throw new Error("The list route must not read a key.");
    },
    getPause: async () => {
      throw new Error("The list route must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("The list route must not read an event.");
    },
    getActivityEntry: async () => {
      throw new Error("The list route must not read an activity entry.");
    },
    list:
      options.list ??
      (async (who, input): Promise<ListMessagesResult> => {
        fakes.lists.push({ caller: who, input });
        return { ok: true, messages: [item], nextCursor: "next-cursor_1" };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, query = "", init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(`/v1/emails${query}`, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

const CONTACT = "ctc_abcdefghijklmnopqrstuvwx";

describe("GET /v1/emails for one contact", () => {
  it("gives core the contact ID", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `?contactId=${CONTACT}`);
    expect(response.status).toBe(200);
    expect(fakes.lists).toEqual([{ caller: READER, input: { contactId: CONTACT } }]);
  });

  it("gives core no contact ID when none was sent", async () => {
    const fakes = makeFakes();
    await call(fakes, "?status=sent");
    expect(fakes.lists[0]?.input).toEqual({ status: "sent" });
  });

  it("works with every other filter and with a cursor", async () => {
    const fakes = makeFakes();
    await call(
      fakes,
      `?limit=5&cursor=abc_-123&status=delivered&stream=marketing&contactId=${CONTACT}&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z`,
    );
    expect(fakes.lists[0]?.input).toEqual({
      limit: 5,
      cursor: "abc_-123",
      status: "delivered",
      stream: "marketing",
      contactId: CONTACT,
      since: new Date("2026-12-20T00:00:00.000Z"),
      until: new Date("2026-12-23T00:00:00.000Z"),
    });
  });

  it.each([
    ["an ID of another kind", "?contactId=msg_abcdefghijklmnopqrstuvwx"],
    ["an ID that is too short", "?contactId=ctc_abc"],
    ["an ID that is too long", `?contactId=${CONTACT}y`],
    ["an ID with a bad character", "?contactId=ctc_abcdefghijklmnopqrstuv-x"],
    ["text in front of the ID", `?contactId=x${CONTACT}`],
    ["an address", "?contactId=person%40example.org"],
    ["an empty ID", "?contactId="],
    ["an ID that comes twice", `?contactId=${CONTACT}&contactId=${CONTACT}`],
  ])(
    "answers 400 invalid_request for %s, naming the field, without asking core",
    async (_name, query) => {
      const fakes = makeFakes();
      const response = await call(fakes, query);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "invalid_request", field: "contactId" },
      });
      expect(fakes.lists).toEqual([]);
    },
  );

  it("still checks the scope before the contact ID", async () => {
    const fakes = makeFakes({ caller: SENDER_ONLY });
    const response = await call(fakes, "?contactId=nonsense");
    expect(response.status).toBe(403);
    expect(fakes.lists).toEqual([]);
  });
});
