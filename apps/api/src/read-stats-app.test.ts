import type {
  AuthenticateResult,
  GetStatsInput,
  GetStatsResult,
  KeyCaller,
  StatsView,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/stats route, with every dependency faked (D-062).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const OTHER_SCOPES: KeyCaller = { ...READER, scopes: ["emails:send", "domains:read"] };
const WINDOW = "since=2026-12-10T00:00:00Z&until=2026-12-20T00:00:00.500Z";

const stats: StatsView = {
  since: new Date("2026-12-10T00:00:00.000Z"),
  until: new Date("2026-12-20T00:00:00.500Z"),
  emails: {
    total: 3,
    byStatus: { queued: 0, sent: 1, delivered: 2, bounced: 0, complained: 0, failed: 0 },
  },
  events: {
    total: 2,
    byType: {
      delivered: 2,
      hard_bounce: 0,
      soft_bounce: 0,
      complaint: 0,
      reject: 0,
      delivery_delay: 0,
    },
  },
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  reads: { caller: KeyCaller; input: GetStatsInput }[];
};

function makeFakes(options: { caller?: KeyCaller; getStats?: AppDeps["getStats"] } = {}): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], reads: [] };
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
      throw new Error("The stats route must not send.");
    },
    enqueue: async () => {
      throw new Error("The stats route must not queue.");
    },
    upsertContact: async () => {
      throw new Error("The stats route must not write contacts.");
    },
    changeContactDetails: async () => {
      throw new Error("The stats route must not call changeContactDetails.");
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
      throw new Error("The stats route must not read an email.");
    },
    list: async () => {
      throw new Error("The stats route must not list emails.");
    },
    listContacts: async () => {
      throw new Error("The stats route must not list contacts.");
    },
    getContact: async () => {
      throw new Error("The stats route must not read a contact.");
    },
    searchEvents: async () => {
      throw new Error("The stats route must not search events.");
    },
    listDomains: async () => {
      throw new Error("The stats route must not list domains.");
    },
    getDomain: async () => {
      throw new Error("The stats route must not read a domain.");
    },
    listSuppressions: async () => {
      throw new Error("The stats route must not list suppressions.");
    },
    getStreams: async () => {
      throw new Error("The stats route must not read streams.");
    },
    listSenders: async () => {
      throw new Error("The stats route must not list senders.");
    },
    readActivity: async () => {
      throw new Error("The stats route must not read the activity log.");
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
      throw new Error("The stats route must not list keys.");
    },
    listConsents: async () => {
      throw new Error("The stats route must not list consent records.");
    },
    listPauses: async () => {
      throw new Error("The stats route must not list pauses.");
    },
    getSender: async () => {
      throw new Error("The stats route must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error("The stats route must not read a suppression.");
    },
    getKey: async () => {
      throw new Error("The stats route must not read a key.");
    },
    getPause: async () => {
      throw new Error("The stats route must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("The stats route must not read an event.");
    },
    getActivityEntry: async () => {
      throw new Error("The stats route must not read an activity entry.");
    },
    getStats:
      options.getStats ??
      (async (who, input): Promise<GetStatsResult> => {
        fakes.reads.push({ caller: who, input });
        return { ok: true, stats };
      }),
  };
  return fakes;
}

const call = (
  fakes: Fakes,
  query = `?${WINDOW}`,
  init: { method?: string; auth?: string | null } = {},
) =>
  createApp(fakes.deps).request(`/v1/stats${query}`, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/stats", () => {
  it("answers 200 with the numbers, with times as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      since: "2026-12-10T00:00:00.000Z",
      until: "2026-12-20T00:00:00.500Z",
      emails: {
        total: 3,
        byStatus: { queued: 0, sent: 1, delivered: 2, bounced: 0, complained: 0, failed: 0 },
      },
      events: {
        total: 2,
        byType: {
          delivered: 2,
          hard_bounce: 0,
          soft_bounce: 0,
          complaint: 0,
          reject: 0,
          delivery_delay: 0,
        },
      },
    });
  });

  it("gives core the caller from the key and both times as dates", async () => {
    const fakes = makeFakes();
    await call(fakes);
    expect(fakes.reads).toEqual([
      {
        caller: READER,
        input: {
          since: new Date("2026-12-10T00:00:00.000Z"),
          until: new Date("2026-12-20T00:00:00.500Z"),
        },
      },
    ]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("gives core the since time as since and the until time as until", async () => {
    const fakes = makeFakes();
    await call(fakes, "?until=2026-12-20T00:00:00Z&since=2026-12-10T00:00:00Z");
    expect(fakes.reads[0]?.input.since).toEqual(new Date("2026-12-10T00:00:00Z"));
    expect(fakes.reads[0]?.input.until).toEqual(new Date("2026-12-20T00:00:00Z"));
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no Authorization header, and asks for no key check", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, `?${WINDOW}`, { auth: null });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: {
          code: "invalid_key",
          message: "Send your API key in the Authorization header, as: Bearer <key>.",
          field: "Authorization",
        },
      });
      expect(fakes.authenticated).toEqual([]);
      expect(fakes.reads).toEqual([]);
    });

    it("answers 401 for a key we do not know", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, `?${WINDOW}`, { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(response.status).toBe(401);
      expect(fakes.reads).toEqual([]);
    });

    it("answers 403 missing_scope for a key that may not read emails, and does not look at the query", async () => {
      const fakes = makeFakes({ caller: OTHER_SCOPES });
      const response = await call(fakes, "?nonsense=1");
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: {
          code: "missing_scope",
          message: "This API key cannot read emails. Use a key with the emails:read scope.",
        },
      });
      expect(fakes.reads).toEqual([]);
    });
  });

  describe("the query", () => {
    it.each([
      ["no times at all", "", "since"],
      ["no until time", "?since=2026-12-10T00:00:00Z", "until"],
      ["no since time", "?until=2026-12-20T00:00:00Z", "since"],
      ["a name we do not know", `?${WINDOW}&limit=5`, "limit"],
      ["a time with no Z", "?since=2026-12-10T00:00:00&until=2026-12-20T00:00:00Z", "since"],
      [
        "a time with an offset",
        "?since=2026-12-10T00:00:00%2B01:00&until=2026-12-20T00:00:00Z",
        "since",
      ],
      ["a time that is only a date", "?since=2026-12-10&until=2026-12-20T00:00:00Z", "since"],
      [
        "a day that does not exist",
        "?since=2026-02-30T00:00:00Z&until=2026-12-20T00:00:00Z",
        "since",
      ],
      ["an hour of 24", "?since=2026-12-10T00:00:00Z&until=2026-12-20T24:00:00Z", "until"],
      ["an empty time", "?since=&until=2026-12-20T00:00:00Z", "since"],
      ["a name that comes twice", `?${WINDOW}&since=2026-12-11T00:00:00Z`, "since"],
    ])("answers 400 invalid_request for %s, naming the field", async (_name, query, field) => {
      const fakes = makeFakes();
      const response = await call(fakes, query);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
      expect(fakes.reads).toEqual([]);
    });
  });

  describe("what core says", () => {
    it("passes invalid_window through as 400, with its field", async () => {
      const fakes = makeFakes({
        getStats: async () => ({
          ok: false,
          error: { code: "invalid_window", message: "Example message.", field: "since" },
        }),
      });
      const response = await call(fakes);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: { code: "invalid_window", message: "Example message.", field: "since" },
      });
    });
  });

  it.each(["POST", "PUT", "DELETE", "PATCH"])(
    "answers 405 for %s, saying GET is allowed",
    async (method) => {
      const fakes = makeFakes();
      const response = await call(fakes, `?${WINDOW}`, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(fakes.reads).toEqual([]);
    },
  );
});
