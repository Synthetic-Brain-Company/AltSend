import type {
  AuthenticateResult,
  KeyCaller,
  ListSendersInput,
  ListSendersResult,
  SenderRead,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/senders route, with every dependency faked (D-065).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["domains:read"],
};
const OTHER_SCOPES: KeyCaller = { ...READER, scopes: ["emails:read", "contacts:read"] };
const DOMAIN_ID = "dom_abcdefghijklmnopqrstuvwx";
const entry: SenderRead = {
  id: "snd_abcdefghijklmnopqrstuvwx",
  domainId: DOMAIN_ID,
  fromEmail: "hello@mail.example.com",
  fromName: "Example Team",
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
};
type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  lists: { caller: KeyCaller; input: ListSendersInput }[];
};

function makeFakes(
  options: { caller?: KeyCaller; listSenders?: AppDeps["listSenders"] } = {},
): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], lists: [] };
  const caller = options.caller ?? READER;
  const never = (what: string) => async () => {
    throw new Error(`The sender list must not ${what}.`);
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
    listKeys: never("list keys"),
    listPauses: never("list pauses"),
    getSender: never("read a sender"),
    getSuppression: never("read a suppression"),
    getPause: never("read a pause"),
    getEvent: never("read an event"),
    getActivityEntry: never("read an activity entry"),
    getKey: never("read a key"),
    listConsents: never("list consent records"),
    readActivity: never("read the activity log"),
    getStreams: never("read streams"),
    listSuppressions: never("list suppressions"),
    listSenders:
      options.listSenders ??
      (async (who, input): Promise<ListSendersResult> => {
        fakes.lists.push({ caller: who, input });
        return { ok: true, senders: [entry], nextCursor: "next-cursor_1" };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, query = "", init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(`/v1/senders${query}`, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/senders with a time range", () => {
  it("gives core the since and until times as dates", async () => {
    const fakes = makeFakes();
    const response = await call(
      fakes,
      "?since=2026-12-20T00:00:00Z&until=2026-12-22T09:00:00.123Z",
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
    await call(fakes, "?since=2026-12-20T00:00:00Z");
    await call(fakes, "?until=2026-12-22T00:00:00Z");
    expect(fakes.lists.map((list) => list.input)).toEqual([
      { since: new Date("2026-12-20T00:00:00.000Z") },
      { until: new Date("2026-12-22T00:00:00.000Z") },
    ]);
  });

  it("gives core no time when none was sent", async () => {
    const fakes = makeFakes();
    await call(fakes, "?domainId=dom_abcdefghijklmnopqrstuvwx");
    expect(fakes.lists[0]?.input).toEqual({ domainId: "dom_abcdefghijklmnopqrstuvwx" });
  });

  it("works with the other filters and with a cursor", async () => {
    const fakes = makeFakes();
    await call(
      fakes,
      "?limit=5&cursor=abc_-123&domainId=dom_abcdefghijklmnopqrstuvwx&since=2026-12-20T00:00:00Z&until=2026-12-23T00:00:00Z",
    );
    expect(fakes.lists[0]?.input).toEqual({
      limit: 5,
      cursor: "abc_-123",
      domainId: "dom_abcdefghijklmnopqrstuvwx",
      since: new Date("2026-12-20T00:00:00.000Z"),
      until: new Date("2026-12-23T00:00:00.000Z"),
    });
  });

  it.each(["2026-12-22T09:00:00Z", "2026-12-22T09:00:00.1Z", "2026-12-22T09:00:00.12Z"])(
    "accepts the time %s",
    async (time) => {
      const fakes = makeFakes();
      expect((await call(fakes, `?since=${time}`)).status).toBe(200);
      expect(fakes.lists[0]?.input.since).toEqual(new Date(time));
    },
  );

  it("accepts 29 February in a leap year", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, "?since=2028-02-29T00:00:00Z")).status).toBe(200);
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
      const response = await call(fakes, query);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
      expect(fakes.lists).toEqual([]);
    },
  );

  it("does not refuse a window where since is after until, and leaves that to core", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "?since=2026-12-23T00:00:00Z&until=2026-12-22T00:00:00Z");
    expect(response.status).toBe(200);
    expect(fakes.lists).toHaveLength(1);
  });

  it("still checks the scope before the time", async () => {
    const fakes = makeFakes({ caller: OTHER_SCOPES });
    const response = await call(fakes, "?since=nonsense");
    expect(response.status).toBe(403);
    expect(fakes.lists).toEqual([]);
  });
});
