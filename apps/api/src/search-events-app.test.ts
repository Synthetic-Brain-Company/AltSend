import type {
  AuthenticateResult,
  EventView,
  KeyCaller,
  SearchEventsInput,
  SearchEventsResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/events route, with every dependency faked (D-060).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const SENDER_ONLY: KeyCaller = { ...READER, scopes: ["emails:send", "contacts:read"] };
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

describe("GET /v1/events", () => {
  it("answers 200 with the page, with dates as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      data: [
        {
          id: "evt_abcdefghijklmnopqrstuvwx",
          messageId: MESSAGE,
          type: "delivered",
          occurredAt: "2026-12-22T09:00:09.000Z",
          likelyMachine: false,
        },
      ],
      nextCursor: "next-cursor_1",
    });
  });

  it("answers an empty page and a null cursor at the end of the list", async () => {
    const fakes = makeFakes({
      searchEvents: async () => ({ ok: true, events: [], nextCursor: null }),
    });
    expect(await (await call(fakes)).json()).toEqual({ data: [], nextCursor: null });
  });

  it("gives core the caller from the key, and only the fields that were sent", async () => {
    const fakes = makeFakes();
    await call(fakes);
    expect(fakes.searches).toEqual([{ caller: READER, input: {} }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("gives core the limit as a number, the times as dates, and the rest as they are", async () => {
    const fakes = makeFakes();
    await call(
      fakes,
      `?limit=25&cursor=abc_-123&type=hard_bounce&messageId=${MESSAGE}&since=2026-12-20T00:00:00Z&until=2026-12-22T09:00:00.123Z`,
    );
    expect(fakes.searches[0]?.input).toEqual({
      limit: 25,
      cursor: "abc_-123",
      type: "hard_bounce",
      messageId: MESSAGE,
      since: new Date("2026-12-20T00:00:00.000Z"),
      until: new Date("2026-12-22T09:00:00.123Z"),
    });
  });

  it.each(["0", "101", "0007"])("leaves the range of the limit %s to core", async (limit) => {
    const fakes = makeFakes();
    expect((await call(fakes, `?limit=${limit}`)).status).toBe(200);
    expect(fakes.searches[0]?.input).toEqual({ limit: Number(limit) });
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
      expect(fakes.searches).toEqual([]);
    });

    it.each(["Basic abc", "Bearer", "Bearer a b", SECRET])(
      "answers 401 for the header %j",
      async (header) => {
        const fakes = makeFakes();
        expect((await call(fakes, "", { auth: header })).status).toBe(401);
        expect(fakes.searches).toEqual([]);
      },
    );

    it("answers 401 for a key we do not know", async () => {
      const fakes = makeFakes();
      expect((await call(fakes, "", { auth: `Bearer sk_${"B".repeat(43)}` })).status).toBe(401);
      expect(fakes.searches).toEqual([]);
    });

    it("answers 403 missing_scope for a key that may not read emails, and does not look at the query", async () => {
      const fakes = makeFakes({ caller: SENDER_ONLY });
      const response = await call(fakes, "?nonsense=1&limit=abc");
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: {
          code: "missing_scope",
          message: "This API key cannot read emails. Use a key with the emails:read scope.",
        },
      });
      expect(fakes.searches).toEqual([]);
    });
  });

  describe("the query", () => {
    it.each([
      ["a name we do not know", "?page=2", "page"],
      ["a limit with letters", "?limit=abc", "limit"],
      ["a limit with a decimal point", "?limit=2.5", "limit"],
      ["a limit with an exponent", "?limit=1e1", "limit"],
      ["an empty limit", "?limit=", "limit"],
      ["a type we do not know", "?type=viewed", "type"],
      [
        "an email ID that is not one of ours",
        "?messageId=ctc_abcdefghijklmnopqrstuvwx",
        "messageId",
      ],
      ["an email ID with text in front", `?messageId=x${MESSAGE}`, "messageId"],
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
      ["a cursor that is too long", `?cursor=${"A".repeat(201)}`, "cursor"],
      ["a name that comes twice", "?type=delivered&type=reject", "type"],
    ])("answers 400 invalid_request for %s, naming the field", async (_name, query, field) => {
      const fakes = makeFakes();
      const response = await call(fakes, query);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
      expect(fakes.searches).toEqual([]);
    });

    it("accepts every type", async () => {
      for (const type of [
        "delivered",
        "hard_bounce",
        "soft_bounce",
        "complaint",
        "reject",
        "delivery_delay",
      ]) {
        const fakes = makeFakes();
        expect((await call(fakes, `?type=${type}`)).status).toBe(200);
      }
    });

    it.each([
      "2026-12-22T09:00:00Z",
      "2026-12-22T09:00:00.1Z",
      "2026-12-22T09:00:00.12Z",
      "2026-12-22T09:00:00.123Z",
      "2028-02-29T00:00:00Z",
      "2026-12-31T23:59:59.999Z",
      "2026-01-01T00:00:00Z",
    ])("accepts the time %s", async (time) => {
      const fakes = makeFakes();
      expect((await call(fakes, `?since=${time}`)).status).toBe(200);
      expect(fakes.searches[0]?.input.since).toEqual(new Date(time));
    });
  });

  describe("what core says", () => {
    it.each([
      ["invalid_limit", "limit"],
      ["invalid_cursor", "cursor"],
    ] as const)("passes %s through as 400, with its field", async (code, field) => {
      const fakes = makeFakes({
        searchEvents: async () => ({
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

  it.each(["POST", "PUT", "DELETE", "PATCH"])(
    "answers 405 for %s, saying GET is allowed",
    async (method) => {
      const fakes = makeFakes();
      const response = await call(fakes, "", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(fakes.searches).toEqual([]);
    },
  );
});
