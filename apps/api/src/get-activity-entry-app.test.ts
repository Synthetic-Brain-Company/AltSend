import type {
  ActivityRead,
  AuthenticateResult,
  GetActivityEntryResult,
  KeyCaller,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The GET /v1/activity/{id} route, with every dependency faked (D-073).
const SECRET = `sk_${"A".repeat(43)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["activity:read"],
};
const OTHER_SCOPES: KeyCaller = {
  ...READER,
  scopes: ["emails:read", "domains:read", "keys:read"],
};
const MISSING_SCOPE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read the activity log. Use a key with the activity:read scope.",
  },
};

const ENTRY_ID = "act_abcdefghijklmnopqrstuvwx";
const entry: ActivityRead = {
  id: ENTRY_ID,
  actorType: "key",
  actorId: "key_example",
  action: "api_key.created",
  targetType: "api_key",
  targetId: "key_abcdefghijklmnopqrstuvwx",
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
};
const entryJson = {
  id: ENTRY_ID,
  actorType: "key",
  actorId: "key_example",
  action: "api_key.created",
  targetType: "api_key",
  targetId: "key_abcdefghijklmnopqrstuvwx",
  createdAt: "2026-12-22T09:00:09.000Z",
};
const NOT_FOUND = {
  error: {
    code: "activity_not_found",
    message: "No activity entry with this ID. Check the ID and try again.",
    field: "id",
  },
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  gets: { caller: KeyCaller; input: { entryId: string } }[];
};

function makeFakes(
  options: { caller?: KeyCaller; getActivityEntry?: AppDeps["getActivityEntry"] } = {},
): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], gets: [] };
  const caller = options.caller ?? READER;
  const never = (what: string) => async () => {
    throw new Error(`The activity entry read must not ${what}.`);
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
    getStreams: never("read streams"),
    listSuppressions: never("list suppressions"),
    listSenders: never("list senders"),
    readActivity: never("read the activity log"),
    getKey: never("read a key"),
    getPause: never("read a pause"),
    getEvent: never("read an event"),
    getActivityEntry:
      options.getActivityEntry ??
      (async (who, input): Promise<GetActivityEntryResult> => {
        fakes.gets.push({ caller: who, input });
        return { ok: true, entry: entry };
      }),
  };
  return fakes;
}

const call = (fakes: Fakes, id: string, init: { method?: string; auth?: string | null } = {}) =>
  createApp(fakes.deps).request(`/v1/activity/${id}`, {
    method: init.method ?? "GET",
    headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
  });

describe("GET /v1/activity/{id}", () => {
  it("answers 200 with the entry, with the date as ISO text and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, ENTRY_ID);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(entryJson);
  });

  it("gives core the caller from the key and the ID from the path", async () => {
    const fakes = makeFakes();
    await call(fakes, ENTRY_ID);
    expect(fakes.gets).toEqual([{ caller: READER, input: { entryId: ENTRY_ID } }]);
    expect(fakes.authenticated).toEqual([SECRET]);
  });

  it("answers 404 activity_not_found when core says so", async () => {
    const fakes = makeFakes({
      getActivityEntry: async () => ({
        ok: false,
        error: { ...NOT_FOUND.error, code: "activity_not_found" as const },
      }),
    });
    const response = await call(fakes, ENTRY_ID);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
  });

  it.each([
    ["an ID of another kind", "key_abcdefghijklmnopqrstuvwx"],
    ["an ID that is too short", "act_abc"],
    ["an ID that is too long", "act_abcdefghijklmnopqrstuvwxy"],
    ["an ID with a bad character", "act_abcdefghijklmnopqrstuv-x"],
    ["text in front of the ID", "xact_abcdefghijklmnopqrstuvwx"],
    ["a name and not an ID", "api_key.created"],
  ])("answers 404 activity_not_found for %s, without asking core", async (_name, id) => {
    const fakes = makeFakes();
    const response = await call(fakes, id);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect(fakes.gets).toEqual([]);
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no Authorization header, and asks for no key check", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, ENTRY_ID, { auth: null });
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
        expect((await call(fakes, ENTRY_ID, { auth: header })).status).toBe(401);
        expect(fakes.gets).toEqual([]);
      },
    );

    it("answers 401 for a key we do not know", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, ENTRY_ID, { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(response.status).toBe(401);
      expect(fakes.gets).toEqual([]);
    });

    it("answers 403 missing_scope for a key that may not read the activity log, even for a bad ID", async () => {
      const fakes = makeFakes({ caller: OTHER_SCOPES });
      for (const id of [ENTRY_ID, "nonsense"]) {
        const response = await call(fakes, id);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual(MISSING_SCOPE);
      }
      expect(fakes.gets).toEqual([]);
    });
  });

  it.each(["POST", "PUT", "DELETE", "PATCH"])(
    "gives the no-such-route answer for %s, as nothing else is on this path",
    async (method) => {
      const fakes = makeFakes();
      const response = await call(fakes, ENTRY_ID, { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
      expect(fakes.gets).toEqual([]);
    },
  );
});
