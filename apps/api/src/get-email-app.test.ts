import type { AuthenticateResult, GetMessageResult, KeyCaller, MessageView } from "@altsend/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/emails/{id} route, with every dependency faked (D-054).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};
const SENDER_ONLY: KeyCaller = { ...READER, scopes: ["emails:send"] };
const GOOD_ID = "msg_abcdefghijklmnopqrstuvwx";

const view: MessageView = {
  id: GOOD_ID,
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
  events: [{ type: "delivered", occurredAt: new Date("2026-12-22T09:00:09.000Z") }],
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  gets: { caller: KeyCaller; messageId: string }[];
};

function makeFakes(options: { caller?: KeyCaller; get?: AppDeps["get"] } = {}): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], gets: [] };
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
      throw new Error("The read route must not send.");
    },
    enqueue: async () => {
      throw new Error("The read route must not queue.");
    },
    upsertContact: async () => {
      throw new Error("The read route must not write contacts.");
    },
    changeContactDetails: async () => {
      throw new Error("The read route must not call changeContactDetails.");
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
    list: async () => {
      throw new Error("The read route must not list emails.");
    },
    listContacts: async () => {
      throw new Error("The read route must not list contacts.");
    },
    getContact: async () => {
      throw new Error("The read route must not read a contact.");
    },
    searchEvents: async () => {
      throw new Error("The read route must not search events.");
    },
    listDomains: async () => {
      throw new Error("The read route must not list domains.");
    },
    getDomain: async () => {
      throw new Error("The read route must not read a domain.");
    },
    getStats: async () => {
      throw new Error("The read route must not read stats.");
    },
    listSuppressions: async () => {
      throw new Error("The read route must not list suppressions.");
    },
    getStreams: async () => {
      throw new Error("The read route must not read streams.");
    },
    listSenders: async () => {
      throw new Error("The read route must not list senders.");
    },
    readActivity: async () => {
      throw new Error("The read route must not read the activity log.");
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
      throw new Error("The read route must not list keys.");
    },
    listConsents: async () => {
      throw new Error("The read route must not list consent records.");
    },
    listPauses: async () => {
      throw new Error("The read route must not list pauses.");
    },
    getSender: async () => {
      throw new Error("The read route must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error("The read route must not read a suppression.");
    },
    getKey: async () => {
      throw new Error("The read route must not read a key.");
    },
    getPause: async () => {
      throw new Error("The read route must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("The read route must not read an event.");
    },
    getActivityEntry: async () => {
      throw new Error("The read route must not read an activity entry.");
    },
    get:
      options.get ??
      (async (who, input): Promise<GetMessageResult> => {
        fakes.gets.push({ caller: who, messageId: input.messageId });
        return { ok: true, message: view };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, path: string, init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(path, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/emails/{id}", () => {
  afterEach(() => vi.restoreAllMocks());

  it("answers 200 with the email, with dates as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/emails/${GOOD_ID}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      id: GOOD_ID,
      stream: "transactional",
      status: "delivered",
      from: "hello@verified.example.com",
      fromName: "Example Team",
      replyTo: null,
      tags: [],
      to: "person@example.org",
      subject: "Example subject",
      createdAt: "2026-12-22T09:00:00.000Z",
      sentAt: "2026-12-22T09:00:05.000Z",
      failureCode: null,
      broadcastId: null,
      events: [{ type: "delivered", occurredAt: "2026-12-22T09:00:09.000Z" }],
    });
  });

  it("gives core the caller from the key and the ID from the path", async () => {
    const fakes = makeFakes();
    await call(fakes, `/v1/emails/${GOOD_ID}`);
    expect(fakes.gets).toEqual([{ caller: READER, messageId: GOOD_ID }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no Authorization header, and asks for no key check", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/emails/${GOOD_ID}`, { auth: null });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: {
          code: "invalid_key",
          message: "Send your API key in the Authorization header, as: Bearer <key>.",
          field: "Authorization",
        },
      });
      expect(fakes.authenticated).toEqual([]);
      expect(fakes.gets).toEqual([]);
    });

    it.each(["Basic abc", "Bearer", "Bearer a b", SECRET])(
      "answers 401 for the header %j",
      async (header) => {
        const fakes = makeFakes();
        const response = await call(fakes, `/v1/emails/${GOOD_ID}`, { auth: header });
        expect(response.status).toBe(401);
        expect(fakes.gets).toEqual([]);
      },
    );

    it("answers 401 for a key we do not know, and never looks at the email", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/emails/${GOOD_ID}`, {
        auth: `Bearer sk_${"B".repeat(43)}`,
      });
      expect(response.status).toBe(401);
      expect(fakes.gets).toEqual([]);
    });

    it("checks the key before the ID: a bad key with a bad ID gets 401, not 404", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "/v1/emails/not-an-id", {
        auth: `Bearer sk_${"B".repeat(43)}`,
      });
      expect(response.status).toBe(401);
    });
  });

  describe("the scope", () => {
    it("answers 403 missing_scope when core says the key may not read", async () => {
      const fakes = makeFakes({
        caller: SENDER_ONLY,
        get: async () => ({
          ok: false,
          error: { code: "missing_scope", message: "This API key cannot read emails." },
        }),
      });
      const response = await call(fakes, `/v1/emails/${GOOD_ID}`);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: { code: "missing_scope", message: "This API key cannot read emails." },
      });
    });

    it("answers 403 for a key without the scope even when the ID is bad, and does not call core", async () => {
      const fakes = makeFakes({ caller: SENDER_ONLY });
      const response = await call(fakes, "/v1/emails/not-an-id");
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "missing_scope",
      );
      expect(fakes.gets).toEqual([]);
    });
  });

  describe("the ID", () => {
    it.each([
      ["a short one", "msg_abc"],
      ["one that is too long", `${GOOD_ID}x`],
      ["one with another prefix", "txt_abcdefghijklmnopqrstuvwx"],
      ["one in capital letters for the prefix", "MSG_abcdefghijklmnopqrstuvwx"],
      ["one with a dash", "msg_abcdefghijklmnopqrstuv-x"],
      ["one with an underscore inside", "msg_abcdefghijklmnopqrstuv_x"],
      ["one with a dot", "msg_abcdefghijklmnopqrstuvw."],
      ["one with text in front of it", "xmsg_abcdefghijklmnopqrstuvwx"],
      ["a plain word", "latest"],
      ["a path trick", "..%2Fkeys"],
    ])("answers 404 message_not_found for %s, without asking core", async (_name, id) => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/emails/${id}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: {
          code: "message_not_found",
          message: "No email with this ID. Check the ID and try again.",
          field: "id",
        },
      });
      expect(fakes.gets).toEqual([]);
    });

    it("accepts an ID of letters and digits in both cases", async () => {
      const fakes = makeFakes();
      const id = "msg_Abc123XYZ789abcdefghijkl";
      expect(id).toHaveLength(28);
      const response = await call(fakes, `/v1/emails/${id}`);
      expect(response.status).toBe(200);
      expect(fakes.gets[0]?.messageId).toBe(id);
    });

    it("answers 404 message_not_found when core finds no such email", async () => {
      const fakes = makeFakes({
        get: async () => ({
          ok: false,
          error: { code: "message_not_found", message: "No email with this ID.", field: "id" },
        }),
      });
      const response = await call(fakes, `/v1/emails/${GOOD_ID}`);
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "message_not_found",
      );
    });
  });

  describe("other methods and paths", () => {
    it.each(["POST", "PUT", "DELETE", "PATCH"])(
      "answers 405 for %s and names GET",
      async (method) => {
        const fakes = makeFakes();
        const response = await call(fakes, `/v1/emails/${GOOD_ID}`, { method });
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET");
        expect(fakes.gets).toEqual([]);
      },
    );

    it("keeps the send route as it was: PUT /v1/emails is still 405 with Allow: GET, POST", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "/v1/emails", { method: "PUT" });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
    });

    it("answers 404 not_found for a deeper path", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, `/v1/emails/${GOOD_ID}/events`);
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("not_found");
    });
  });

  it("answers 500 internal_error when core throws, and the answer and the log hold no text from the error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fakes = makeFakes({
      get: async () => {
        throw new Error("database said no for person@example.org");
      },
    });
    const response = await call(fakes, `/v1/emails/${GOOD_ID}`);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).toContain("internal_error");
    expect(text).not.toContain("person@example.org");
    expect(String(log.mock.calls[0]?.[0])).not.toContain("person@example.org");
  });
});
