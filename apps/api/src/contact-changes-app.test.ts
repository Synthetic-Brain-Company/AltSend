import type {
  AuthenticateResult,
  DeleteContactResult,
  ImportContactsInput,
  ImportContactsResult,
  KeyCaller,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The routes that import and delete contacts, with every dependency faked (D-102).
const SECRET = `sk_${"A".repeat(43)}`;
const ID = "ctc_abcdefghijklmnopqrstuvwx";
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["contacts:write", "contacts:subscribe", "contacts:delete"],
};
const DELETER: KeyCaller = { ...WRITER, scopes: ["contacts:delete"] };
const IMPORTER: KeyCaller = { ...WRITER, scopes: ["contacts:write"] };

type Fakes = {
  deps: AppDeps;
  imports: ImportContactsInput[];
  deletes: string[];
  callers: KeyCaller[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    importContacts?: AppDeps["importContacts"];
    deleteContact?: AppDeps["deleteContact"];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    imports: [],
    deletes: [],
    callers: [],
  };
  const never = (what: string) => async () => {
    throw new Error(`The contact change routes must not call ${what}.`);
  };
  const caller = options.caller ?? WRITER;
  fakes.deps = {
    maxRequestBytes: 600,
    authenticate: async (secret): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    send: never("send"),
    get: never("get"),
    list: never("list"),
    listContacts: never("listContacts"),
    getContact: never("getContact"),
    searchEvents: never("searchEvents"),
    listDomains: never("listDomains"),
    getDomain: never("getDomain"),
    createBroadcast: never("createBroadcast"),
    listBroadcasts: never("listBroadcasts"),
    getBroadcast: never("getBroadcast"),
    updateBroadcast: never("updateBroadcast"),
    discardBroadcast: never("discardBroadcast"),
    requestBroadcastSend: never("requestBroadcastSend"),
    createKey: never("createKey"),
    revokeKey: never("revokeKey"),
    pauseKey: never("pauseKey"),
    rotateKey: never("rotateKey"),
    changeKey: never("changeKey"),
    addDomain: never("addDomain"),
    verifyDomain: never("verifyDomain"),
    removeDomain: never("removeDomain"),
    getDomainRecords: never("getDomainRecords"),
    getStats: never("getStats"),
    listSuppressions: never("listSuppressions"),
    getStreams: never("getStreams"),
    listSenders: never("listSenders"),
    readActivity: never("readActivity"),
    listKeys: never("listKeys"),
    listApprovals: never("listApprovals"),
    getApproval: never("getApproval"),
    listConsents: never("listConsents"),
    listPauses: never("listPauses"),
    getSender: never("getSender"),
    getPause: never("getPause"),
    getEvent: never("getEvent"),
    getActivityEntry: never("getActivityEntry"),
    getKey: never("getKey"),
    getSuppression: never("getSuppression"),
    enqueue: never("enqueue"),
    upsertContact: never("upsertContact"),
    changeContactDetails: never("changeContactDetails"),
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
    createList: never("createList"),
    listLists: never("listLists"),
    getList: never("getList"),
    renameList: never("renameList"),
    deleteList: never("deleteList"),
    deleteTemplate: never("deleteTemplate"),
    pullBackSendTime: never("pullBackSendTime"),
    mergeContacts: never("mergeContacts"),
    deleteSegment: never("deleteSegment"),
    addListContacts: never("addListContacts"),
    removeListContact: never("removeListContact"),
    listListContacts: never("listListContacts"),
    getUsage: never("read usage"),
    sendBroadcast: never("send a broadcast"),
    enqueueMarketing: never("queue marketing mail"),
    getBroadcastResults: never("read broadcast results"),
    blockAddress: never("block an address"),
    unsubscribeContact: never("unsubscribe a contact"),
    blockAddresses: never("block addresses"),
    unsubscribeContacts: never("unsubscribe contacts"),
    createSender: never("make a sender"),
    renameSender: never("rename a sender"),
    deleteSender: never("remove a sender"),
    withdrawApproval: never("withdraw an approval"),
    cancelBroadcast: never("cancel a broadcast"),
    duplicateBroadcast: never("duplicateBroadcast"),
    previewBroadcast: never("previewBroadcast"),
    listContactLists: never("listContactLists"),
    importContacts:
      options.importContacts ??
      (async (who, input): Promise<ImportContactsResult> => {
        fakes.callers.push(who);
        fakes.imports.push(input);
        return {
          ok: true,
          outcome: "imported",
          total: 3,
          created: 2,
          existing: 1,
          subscribed: 2,
          skippedSuppressed: 0,
          addedToList: 0,
        };
      }),
    deleteContact:
      options.deleteContact ??
      (async (who, input): Promise<DeleteContactResult> => {
        fakes.callers.push(who);
        fakes.deletes.push(input.contactId);
        return { ok: true, outcome: "deleted", contactId: input.contactId };
      }),
  };
  return fakes;
}

const call = (
  fakes: Fakes,
  path: string,
  init: { method?: string; auth?: string | null; body?: string } = {},
) =>
  createApp(fakes.deps).request(path, {
    method: init.method ?? "GET",
    headers: {
      ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
const json = (body: unknown) => JSON.stringify(body);
const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; field?: string } }).error;
const LIST = { contacts: [{ email: "a@example.org" }, { email: "b@example.org" }] };

describe("POST /v1/contacts/import", () => {
  it("answers 200 with the counts, and no store header", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/contacts/import", { method: "POST", body: json(LIST) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      status: "imported",
      total: 3,
      created: 2,
      existing: 1,
      subscribed: 2,
      skippedSuppressed: 0,
      addedToList: 0,
    });
    expect(fakes.imports).toEqual([LIST]);
    expect(fakes.callers).toEqual([WRITER]);
  });

  it("gives subscribe and the note to core", async () => {
    const fakes = makeFakes();
    const body = { ...LIST, subscribe: true, consentNote: "Ticked the box." };
    await call(fakes, "/v1/contacts/import", { method: "POST", body: json(body) });
    expect(fakes.imports).toEqual([body]);
  });

  it("answers 202 with the approval when a person has to approve, and no counts", async () => {
    const fakes = makeFakes({
      importContacts: async () => ({
        ok: true,
        outcome: "approval_pending",
        approvalId: "apr_abcdefghijklmnopqrstuvwx",
        total: 1500,
      }),
    });
    const response = await call(fakes, "/v1/contacts/import", { method: "POST", body: json(LIST) });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      status: "approval_pending",
      total: 1500,
      approval: { id: "apr_abcdefghijklmnopqrstuvwx", status: "pending" },
    });
  });

  it("answers the error that core gives, with its status", async () => {
    const cases = [
      ["invalid_import", 400],
      ["invalid_email", 400],
      ["invalid_note", 400],
      ["approval_required", 409],
      ["key_limit_reached", 429],
    ] as const;
    for (const [code, status] of cases) {
      const fakes = makeFakes({
        importContacts: async () => ({
          ok: false,
          error: { code, message: "Example message.", field: "contacts" },
        }),
      });
      const response = await call(fakes, "/v1/contacts/import", {
        method: "POST",
        body: json(LIST),
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: { code, message: "Example message.", field: "contacts" },
      });
    }
  });

  it("answers 401 without a key, and 401 for a key that is not valid", async () => {
    const fakes = makeFakes();
    const none = await call(fakes, "/v1/contacts/import", {
      method: "POST",
      auth: null,
      body: json(LIST),
    });
    expect(none.status).toBe(401);
    expect((await errorOf(none)).field).toBe("Authorization");
    const wrong = await call(fakes, "/v1/contacts/import", {
      method: "POST",
      auth: `Bearer sk_${"B".repeat(43)}`,
      body: json(LIST),
    });
    expect(wrong.status).toBe(401);
    expect(fakes.imports).toEqual([]);
  });

  it("answers 403 without the contacts:write scope, before it reads the body", async () => {
    const fakes = makeFakes({ caller: DELETER });
    const response = await call(fakes, "/v1/contacts/import", { method: "POST", body: "{" });
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe("missing_scope");
    expect(fakes.imports).toEqual([]);
  });

  it("refuses a body that is not JSON, has the wrong shape or has an unknown field", async () => {
    const bad = [
      "{",
      json({}),
      json({ contacts: "a@example.org" }),
      json({ contacts: [{ email: 5 }] }),
      json({ contacts: [{ email: "a@example.org", name: "A" }] }),
      json({ ...LIST, subscribe: "yes" }),
      json({ ...LIST, consentNote: 5 }),
      json({ ...LIST, extra: 1 }),
    ];
    for (const body of bad) {
      const fakes = makeFakes({ caller: IMPORTER });
      const response = await call(fakes, "/v1/contacts/import", { method: "POST", body });
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe("invalid_request");
      expect(fakes.imports).toEqual([]);
    }
  });

  it("answers 413 for a body over the limit", async () => {
    const fakes = makeFakes();
    const body = json({
      contacts: Array.from({ length: 100 }, (_, i) => ({ email: `p${i}@example.org` })),
    });
    const response = await call(fakes, "/v1/contacts/import", { method: "POST", body });
    expect(response.status).toBe(413);
    expect((await errorOf(response)).code).toBe("request_too_large");
    expect(fakes.imports).toEqual([]);
  });

  it("does not read an Idempotency-Key and never calls a delete", async () => {
    const fakes = makeFakes();
    const response = await createApp(fakes.deps).request("/v1/contacts/import", {
      method: "POST",
      headers: {
        authorization: `Bearer ${SECRET}`,
        "content-type": "application/json",
        "idempotency-key": "has space",
      },
      body: json(LIST),
    });
    expect(response.status).toBe(200);
    expect(fakes.deletes).toEqual([]);
  });

  it("is not a contact ID: reading the contact import gives contact_not_found", async () => {
    const fakes = makeFakes({ caller: { ...WRITER, scopes: ["contacts:read"] } });
    const response = await call(fakes, "/v1/contacts/import");
    expect(response.status).toBe(404);
    expect(await errorOf(response)).toMatchObject({ code: "contact_not_found" });
    expect(fakes.imports).toEqual([]);
  });
});

describe("DELETE /v1/contacts/{id}", () => {
  it("answers 200 with deleted true", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/contacts/${ID}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ id: ID, deleted: true });
    expect(fakes.deletes).toEqual([ID]);
    expect(fakes.callers).toEqual([WRITER]);
  });

  it("answers 202 with the approval when a person has to approve, and says nothing is deleted", async () => {
    const fakes = makeFakes({
      deleteContact: async () => ({
        ok: true,
        outcome: "approval_pending",
        contactId: ID,
        approvalId: "apr_abcdefghijklmnopqrstuvwx",
      }),
    });
    const response = await call(fakes, `/v1/contacts/${ID}`, { method: "DELETE" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      id: ID,
      approval: { id: "apr_abcdefghijklmnopqrstuvwx", status: "pending" },
    });
  });

  it("answers the error that core gives, with its status", async () => {
    const cases = [
      ["contact_not_found", 404],
      ["contact_has_history", 409],
      ["approval_required", 409],
      ["key_limit_reached", 429],
    ] as const;
    for (const [code, status] of cases) {
      const fakes = makeFakes({
        deleteContact: async () => ({
          ok: false,
          error: { code, message: "Example message.", field: "id" },
        }),
      });
      const response = await call(fakes, `/v1/contacts/${ID}`, { method: "DELETE" });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: { code, message: "Example message.", field: "id" },
      });
    }
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/contacts/${ID}`, { method: "DELETE", auth: null });
    expect(response.status).toBe(401);
    expect(fakes.deletes).toEqual([]);
  });

  it("answers 403 without the contacts:delete scope, before it reads the ID", async () => {
    const fakes = makeFakes({ caller: IMPORTER });
    for (const id of [ID, "nope"]) {
      const response = await call(fakes, `/v1/contacts/${id}`, { method: "DELETE" });
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe("missing_scope");
    }
    expect(fakes.deletes).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without calling core", async () => {
    const fakes = makeFakes({ caller: DELETER });
    for (const id of [
      "nope",
      "ctc_short",
      "ctc_abcdefghijklmnopqrstuvw!",
      "bct_abcdefghijklmnopqrstuvwx",
    ]) {
      const response = await call(fakes, `/v1/contacts/${id}`, { method: "DELETE" });
      expect(response.status).toBe(404);
      expect(await errorOf(response)).toMatchObject({ code: "contact_not_found", field: "id" });
    }
    expect(fakes.deletes).toEqual([]);
  });

  it("keeps the other methods on a contact as before", async () => {
    const fakes = makeFakes();
    for (const method of ["POST", "PUT"]) {
      const response = await call(fakes, `/v1/contacts/${ID}`, { method });
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe("not_found");
    }
    expect(fakes.deletes).toEqual([]);
  });
});
