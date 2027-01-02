import type {
  AuthenticateResult,
  KeyCaller,
  UpsertContactInput,
  UpsertContactResult,
} from "@altsend/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The POST /v1/contacts route, with every dependency faked (D-056).
const SECRET = `sk_${"A".repeat(43)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["contacts:write"],
};

const contact = {
  id: "ctc_example",
  email: "person@example.org",
  subscriptionStatus: "never_subscribed" as const,
};

type Fakes = {
  deps: AppDeps;
  authenticated: string[];
  calls: { caller: KeyCaller; input: UpsertContactInput }[];
};

function makeFakes(
  options: { caller?: KeyCaller; result?: UpsertContactResult; maxRequestBytes?: number } = {},
): Fakes {
  const fakes: Fakes = { deps: undefined as unknown as AppDeps, authenticated: [], calls: [] };
  fakes.deps = {
    maxRequestBytes: options.maxRequestBytes ?? 2000,
    authenticate: async (secret): Promise<AuthenticateResult> => {
      fakes.authenticated.push(secret);
      return secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } };
    },
    send: async () => {
      throw new Error("The contacts route must not send.");
    },
    enqueue: async () => {
      throw new Error("The contacts route must not queue.");
    },
    get: async () => {
      throw new Error("The contacts route must not read emails.");
    },
    list: async () => {
      throw new Error("The contacts route must not list emails.");
    },
    listContacts: async () => {
      throw new Error("The add route must not list contacts.");
    },
    getContact: async () => {
      throw new Error("The add route must not read a contact.");
    },
    searchEvents: async () => {
      throw new Error("The add route must not search events.");
    },
    listDomains: async () => {
      throw new Error("The add route must not list domains.");
    },
    getDomain: async () => {
      throw new Error("The add route must not read a domain.");
    },
    getStats: async () => {
      throw new Error("The add route must not read stats.");
    },
    listSuppressions: async () => {
      throw new Error("The add route must not list suppressions.");
    },
    getStreams: async () => {
      throw new Error("The add route must not read streams.");
    },
    listSenders: async () => {
      throw new Error("The add route must not list senders.");
    },
    readActivity: async () => {
      throw new Error("The add route must not read the activity log.");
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
      throw new Error("The add route must not list keys.");
    },
    listConsents: async () => {
      throw new Error("The add route must not list consent records.");
    },
    listPauses: async () => {
      throw new Error("The add route must not list pauses.");
    },
    getSender: async () => {
      throw new Error("The add route must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error("The add route must not read a suppression.");
    },
    getKey: async () => {
      throw new Error("The add route must not read a key.");
    },
    getPause: async () => {
      throw new Error("The add route must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("The add route must not read an event.");
    },
    getActivityEntry: async () => {
      throw new Error("The add route must not read an activity entry.");
    },
    upsertContact: async (caller, input) => {
      fakes.calls.push({ caller, input });
      return options.result ?? { ok: true, contact, created: true };
    },
    changeContactDetails: async () => {
      throw new Error("The route should not call changeContactDetails.");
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
  };
  return fakes;
}

const call = (
  fakes: Fakes,
  body: unknown,
  init: { method?: string; auth?: string | null; path?: string } = {},
) =>
  createApp(fakes.deps).request(init.path ?? "/v1/contacts", {
    method: init.method ?? "POST",
    headers: {
      "content-type": "application/json",
      ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("POST /v1/contacts", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("the answer", () => {
    it("answers 201 with the contact when it was created, and no store header", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, { email: "person@example.org" });
      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ...contact, created: true });
    });

    it("answers 200 when the contact was already there", async () => {
      const fakes = makeFakes({ result: { ok: true, contact, created: false } });
      const response = await call(fakes, { email: "person@example.org" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ...contact, created: false });
    });

    it("gives core the caller from the key and the fields from the body, and no more", async () => {
      const fakes = makeFakes();
      await call(fakes, { email: "person@example.org", subscribe: true, consentNote: "Ticked it" });
      expect(fakes.calls).toEqual([
        {
          caller: WRITER,
          input: { email: "person@example.org", subscribe: true, consentNote: "Ticked it" },
        },
      ]);
    });

    it("leaves out the fields that were not sent, rather than sending undefined", async () => {
      const fakes = makeFakes();
      await call(fakes, { email: "person@example.org" });
      expect(Object.keys(fakes.calls[0]?.input ?? {})).toEqual(["email"]);
    });

    it("keeps subscribe: false as false", async () => {
      const fakes = makeFakes();
      await call(fakes, { email: "person@example.org", subscribe: false });
      expect(fakes.calls[0]?.input).toEqual({ email: "person@example.org", subscribe: false });
    });

    it("does not read an Idempotency-Key, so a bad one is not an error", async () => {
      const fakes = makeFakes();
      const response = await createApp(fakes.deps).request("/v1/contacts", {
        method: "POST",
        headers: { authorization: `Bearer ${SECRET}`, "idempotency-key": "has a space" },
        body: JSON.stringify({ email: "person@example.org" }),
      });
      expect(response.status).toBe(201);
    });
  });

  describe("who is calling", () => {
    it("answers 401 with no Authorization header, and does not read the body", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, { email: "person@example.org" }, { auth: null });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: {
          code: "invalid_key",
          message: "Send your API key in the Authorization header, as: Bearer <key>.",
          field: "Authorization",
        },
      });
      expect(fakes.authenticated).toEqual([]);
      expect(fakes.calls).toEqual([]);
    });

    it.each(["Basic abc", "Bearer", "Bearer a b", SECRET])(
      "answers 401 for the header %j",
      async (header) => {
        const fakes = makeFakes();
        const response = await call(fakes, { email: "person@example.org" }, { auth: header });
        expect(response.status).toBe(401);
        expect(fakes.calls).toEqual([]);
      },
    );

    it("answers 401 for a key we do not know, before it reads a bad body", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "not json", { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(response.status).toBe(401);
      expect(fakes.calls).toEqual([]);
    });
  });

  describe("the body", () => {
    it("answers 413 for a body that is too big, and says what to do", async () => {
      const fakes = makeFakes({ maxRequestBytes: 100 });
      const response = await call(fakes, { email: "a".repeat(200) });
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        error: {
          code: "request_too_large",
          message: "The request body is too big. Send a smaller request.",
        },
      });
      expect(fakes.calls).toEqual([]);
    });

    it("answers 400 invalid_request for text that is not JSON", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, "{ nope");
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: {
          code: "invalid_request",
          message: "The request body is not valid JSON. Fix it and try again.",
        },
      });
    });

    it.each([[null], [[]], ["text"], [5]])("answers 400 when the body is %j", async (body) => {
      const fakes = makeFakes();
      const response = await call(fakes, JSON.stringify(body));
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "invalid_request",
      );
      expect(fakes.calls).toEqual([]);
    });

    it("answers 400 and names the field when email is missing", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, { subscribe: true });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { field: string } }).error.field).toBe("email");
    });

    it.each([
      ["email as a number", { email: 5 }, "email"],
      ["subscribe as text", { email: "a@example.org", subscribe: "yes" }, "subscribe"],
      ["subscribe as a number", { email: "a@example.org", subscribe: 1 }, "subscribe"],
      ["consentNote as a number", { email: "a@example.org", consentNote: 5 }, "consentNote"],
      ["a field we do not know", { email: "a@example.org", name: "Pat" }, "name"],
      ["a typo in subscribe", { email: "a@example.org", subscibe: true }, "subscibe"],
    ])("answers 400 for %s, and names the field", async (_name, body, field) => {
      const fakes = makeFakes();
      const response = await call(fakes, body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { field: string } }).error.field).toBe(field);
      expect(fakes.calls).toEqual([]);
    });
  });

  describe("what core says", () => {
    it.each([
      ["missing_scope", 403],
      ["invalid_email", 400],
      ["invalid_note", 400],
      ["recipient_suppressed", 422],
    ] as const)("passes on %s as %i, with its message and field", async (code, status) => {
      const fakes = makeFakes({
        result: { ok: false, error: { code, message: "Text from core.", field: "email" } },
      });
      const response = await call(fakes, { email: "person@example.org" });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: { code, message: "Text from core.", field: "email" },
      });
    });
  });

  describe("other methods", () => {
    it.each(["PUT", "DELETE", "PATCH"])(
      "answers 405 for %s and names GET and POST",
      async (method) => {
        const fakes = makeFakes();
        const response = await createApp(fakes.deps).request("/v1/contacts", {
          method,
          headers: { authorization: `Bearer ${SECRET}` },
        });
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, POST");
        expect(fakes.calls).toEqual([]);
      },
    );

    it("keeps the other routes as they were: PUT /v1/emails is still 405 with Allow: GET, POST", async () => {
      const fakes = makeFakes();
      const response = await createApp(fakes.deps).request("/v1/emails", { method: "PUT" });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
    });

    it("answers 404 not_found for a deeper path", async () => {
      const fakes = makeFakes();
      const response = await call(fakes, {}, { path: "/v1/contacts/person@example.org" });
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("not_found");
    });
  });

  it("answers 500 internal_error when core throws, and the answer and the log hold no text from the error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fakes = makeFakes();
    fakes.deps.upsertContact = async () => {
      throw new Error("database said no for person@example.org");
    };
    const response = await call(fakes, { email: "person@example.org" });
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).toContain("internal_error");
    expect(text).not.toContain("person@example.org");
    expect(String(log.mock.calls[0]?.[0])).not.toContain("person@example.org");
  });
});
