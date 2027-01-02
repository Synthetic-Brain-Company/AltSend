import type {
  AddDomainResult,
  AuthenticateResult,
  DomainRead,
  GetDomainRecordsResult,
  KeyCaller,
  RemoveDomainResult,
  VerifyDomainResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The routes that add, check and remove a sending domain, with every dependency faked (D-099).
const SECRET = `sk_${"A".repeat(43)}`;
const DOMAIN_ID = "dom_abcdefghijklmnopqrstuvwx";
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["domains:write"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["domains:read"] };
const OTHER_SCOPES: KeyCaller = {
  ...WRITER,
  scopes: ["emails:read", "emails:send", "contacts:read", "keys:read", "approvals:read"],
};
const MISSING_WRITE = {
  error: {
    code: "missing_scope",
    message: "This API key cannot change domains. Use a key with the domains:write scope.",
  },
};
const MISSING_READ = {
  error: {
    code: "missing_scope",
    message: "This API key cannot read domains. Use a key with the domains:read scope.",
  },
};
const NOT_FOUND = {
  error: {
    code: "domain_not_found" as const,
    message: "No domain with this ID. Check the ID and try again.",
    field: "id",
  },
};

const domain: DomainRead = {
  id: DOMAIN_ID,
  name: "mail.example.com",
  status: "pending",
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
};
const domainJson = { ...domain, createdAt: "2026-12-22T09:00:09.000Z" };
const dnsRecords = [
  {
    type: "CNAME" as const,
    name: "aaa._domainkey.mail.example.com",
    value: "aaa.dkim.amazonses.com",
  },
];

type Fakes = {
  deps: AppDeps;
  added: { caller: KeyCaller; input: { name: string } }[];
  verified: { caller: KeyCaller; input: { domainId: string } }[];
  removed: { caller: KeyCaller; input: { domainId: string } }[];
  records: { caller: KeyCaller; input: { domainId: string } }[];
};

function makeFakes(
  options: {
    caller?: KeyCaller;
    addDomain?: AppDeps["addDomain"];
    verifyDomain?: AppDeps["verifyDomain"];
    removeDomain?: AppDeps["removeDomain"];
    getDomainRecords?: AppDeps["getDomainRecords"];
    listDomains?: AppDeps["listDomains"];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    added: [],
    verified: [],
    removed: [],
    records: [],
  };
  const caller = options.caller ?? WRITER;
  const never = (what: string) => async () => {
    throw new Error(`The domain setup routes must not ${what}.`);
  };
  fakes.deps = {
    maxRequestBytes: 200,
    authenticate: async (secret): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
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
    listDomains: options.listDomains ?? never("list domains"),
    getDomain: never("read a domain"),
    getStats: never("read stats"),
    getSender: never("read a sender"),
    getSuppression: never("read a suppression"),
    getPause: never("read a pause"),
    getEvent: never("read an event"),
    getActivityEntry: never("read an activity entry"),
    getKey: never("read a key"),
    getStreams: never("read streams"),
    listSuppressions: never("list suppressions"),
    listSenders: never("list senders"),
    readActivity: never("read the activity log"),
    listKeys: never("list keys"),
    listApprovals: never("list approvals"),
    getApproval: never("read an approval"),
    listConsents: never("list consents"),
    listPauses: never("list pauses"),
    createBroadcast: never("make a broadcast"),
    importContacts: never("import contacts"),
    deleteContact: never("delete a contact"),
    createList: never("make a list"),
    listLists: never("list lists"),
    getList: never("read a list"),
    renameList: never("rename a list"),
    deleteList: never("delete a list"),
    deleteTemplate: never("delete a template"),
    deleteSegment: never("delete a segment"),
    mergeContacts: never("merge contacts"),
    pullBackSendTime: never("pull back a send time"),
    addListContacts: never("add contacts to a list"),
    removeListContact: never("remove a contact from a list"),
    listListContacts: never("list the contacts of a list"),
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
    listBroadcasts: never("list broadcasts"),
    getBroadcast: never("read a broadcast"),
    updateBroadcast: never("change a broadcast"),
    discardBroadcast: never("discard a broadcast"),
    requestBroadcastSend: never("ask for a broadcast send"),
    createKey: never("make a key"),
    revokeKey: never("revoke a key"),
    pauseKey: never("pause a key"),
    rotateKey: never("rotateKey"),
    changeKey: never("changeKey"),
    addDomain:
      options.addDomain ??
      (async (who, input): Promise<AddDomainResult> => {
        fakes.added.push({ caller: who, input });
        return { ok: true, created: true, domain, dnsRecords };
      }),
    verifyDomain:
      options.verifyDomain ??
      (async (who, input): Promise<VerifyDomainResult> => {
        fakes.verified.push({ caller: who, input });
        return { ok: true, changed: true, domain: { ...domain, status: "verified" }, dnsRecords };
      }),
    removeDomain:
      options.removeDomain ??
      (async (who, input): Promise<RemoveDomainResult> => {
        fakes.removed.push({ caller: who, input });
        return {
          ok: true,
          outcome: "removed",
          changed: true,
          domain: { ...domain, status: "removed" },
        };
      }),
    getDomainRecords:
      options.getDomainRecords ??
      (async (who, input): Promise<GetDomainRecordsResult> => {
        fakes.records.push({ caller: who, input });
        return { ok: true, domain, dnsRecords };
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

const post = (fakes: Fakes, body: unknown, init: { auth?: string | null } = {}) =>
  call(fakes, "/v1/domains", { method: "POST", body: JSON.stringify(body), ...init });

describe("POST /v1/domains", () => {
  it("answers 201 with the domain and the DNS records for a new domain", async () => {
    const fakes = makeFakes();
    const response = await post(fakes, { name: "mail.example.com" });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ...domainJson, dnsRecords, created: true });
    expect(fakes.added).toEqual([{ caller: WRITER, input: { name: "mail.example.com" } }]);
  });

  it("answers 200 and created false for a domain the account already has", async () => {
    const fakes = makeFakes({
      addDomain: async () => ({ ok: true, created: false, domain, dnsRecords }),
    });
    const response = await post(fakes, { name: "mail.example.com" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...domainJson, dnsRecords, created: false });
  });

  it.each([
    ["invalid_domain", 400, "name"],
    ["domain_taken", 409, "name"],
    ["domain_service_unavailable", 503, undefined],
  ] as const)("passes the core error %s on as status %s", async (code, status, field) => {
    const fakes = makeFakes({
      addDomain: async () => ({
        ok: false,
        error:
          field === undefined
            ? { code, message: "Example." }
            : { code, message: "Example.", field },
      }),
    });
    const response = await post(fakes, { name: "mail.example.com" });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      error:
        field === undefined ? { code, message: "Example." } : { code, message: "Example.", field },
    });
  });

  it("answers 403 missing_scope for a key without domains:write, before it reads the body", async () => {
    for (const caller of [READER, OTHER_SCOPES]) {
      const fakes = makeFakes({ caller });
      const response = await call(fakes, "/v1/domains", { method: "POST", body: "not json" });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_WRITE);
      expect(fakes.added).toEqual([]);
    }
  });

  it("answers 401 for a missing key and for a wrong key", async () => {
    const fakes = makeFakes();
    expect((await post(fakes, { name: "a.example.com" }, { auth: null })).status).toBe(401);
    expect((await post(fakes, { name: "a.example.com" }, { auth: "Bearer wrong" })).status).toBe(
      401,
    );
    expect(fakes.added).toEqual([]);
  });

  it.each([
    ["not json", "The request body is not valid JSON"],
    ["[]", "The request body must be a JSON object"],
    ["{}", "The field name is not valid"],
    ['{"name":5}', "The field name is not valid"],
    ['{"name":"a.example.com","extra":1}', "The field extra is not valid"],
  ])("answers 400 invalid_request for the body %s", async (body, text) => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/domains", { method: "POST", body });
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("invalid_request");
    expect(json.error.message).toContain(text);
    expect(fakes.added).toEqual([]);
  });

  it("answers 413 for a body that is too big", async () => {
    const fakes = makeFakes();
    const response = await post(fakes, { name: "a".repeat(300) });
    expect(response.status).toBe(413);
    expect(fakes.added).toEqual([]);
  });
});

describe("GET /v1/domains with the status removed", () => {
  it.each(["pending", "verified", "failed", "removed"])("accepts the status %s", async (status) => {
    const inputs: unknown[] = [];
    const fakes = makeFakes({
      caller: READER,
      listDomains: async (_who, input) => {
        inputs.push(input);
        return { ok: true, domains: [], nextCursor: null };
      },
    });
    expect((await call(fakes, `/v1/domains?status=${status}`)).status).toBe(200);
    expect(inputs).toEqual([{ status }]);
  });

  it("still refuses a status that we do not know", async () => {
    const fakes = makeFakes({ caller: READER });
    expect((await call(fakes, "/v1/domains?status=deleted")).status).toBe(400);
  });
});

describe("POST /v1/domains/{id}/verify", () => {
  it("answers 200 with the domain, the records and whether the status changed", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}/verify`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ...domainJson,
      status: "verified",
      dnsRecords,
      changed: true,
    });
    expect(fakes.verified).toEqual([{ caller: WRITER, input: { domainId: DOMAIN_ID } }]);
  });

  it("passes a core error on", async () => {
    const fakes = makeFakes({
      verifyDomain: async () => ({
        ok: false,
        error: { code: "domain_service_unavailable", message: "Example." },
      }),
    });
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}/verify`, { method: "POST" });
    expect(response.status).toBe(503);
  });

  it("answers 403 for a key without domains:write, even for a bad ID", async () => {
    const fakes = makeFakes({ caller: READER });
    for (const id of [DOMAIN_ID, "nonsense"]) {
      const response = await call(fakes, `/v1/domains/${id}/verify`, { method: "POST" });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_WRITE);
    }
    expect(fakes.verified).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without calling core", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/domains/nonsense/verify", { method: "POST" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect(fakes.verified).toEqual([]);
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}/verify`, {
      method: "POST",
      auth: null,
    });
    expect(response.status).toBe(401);
  });

  it("does not answer GET", async () => {
    const fakes = makeFakes();
    expect((await call(fakes, `/v1/domains/${DOMAIN_ID}/verify`)).status).toBe(404);
  });
});

describe("GET /v1/domains/{id}/dns-records", () => {
  it("answers 200 with the domain and the records", async () => {
    const fakes = makeFakes({ caller: READER });
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}/dns-records`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ domain: domainJson, dnsRecords });
    expect(fakes.records).toEqual([{ caller: READER, input: { domainId: DOMAIN_ID } }]);
  });

  it("answers 403 for a key without domains:read, even for a bad ID", async () => {
    const fakes = makeFakes({ caller: OTHER_SCOPES });
    for (const id of [DOMAIN_ID, "nonsense"]) {
      const response = await call(fakes, `/v1/domains/${id}/dns-records`);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_READ);
    }
    expect(fakes.records).toEqual([]);
  });

  it("answers 404 for a bad ID and passes a core not-found on", async () => {
    const fakes = makeFakes({
      caller: READER,
      getDomainRecords: async () => ({ ok: false, error: NOT_FOUND.error }),
    });
    expect((await call(fakes, "/v1/domains/nonsense/dns-records")).status).toBe(404);
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}/dns-records`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
  });
});

describe("DELETE /v1/domains/{id}", () => {
  it("answers 200 with the removed domain when it is removed", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ...domainJson, status: "removed", changed: true });
    expect(fakes.removed).toEqual([{ caller: WRITER, input: { domainId: DOMAIN_ID } }]);
  });

  it("answers 200 and changed false for a domain that was already removed", async () => {
    const fakes = makeFakes({
      removeDomain: async () => ({
        ok: true,
        outcome: "removed",
        changed: false,
        domain: { ...domain, status: "removed" },
      }),
    });
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "removed", changed: false });
  });

  it("answers 202 with the approval, and says the domain is not removed yet", async () => {
    const fakes = makeFakes({
      removeDomain: async () => ({
        ok: true,
        outcome: "approval_pending",
        approvalId: "apr_abcdefghijklmnopqrstuvwx",
        domain,
      }),
    });
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`, { method: "DELETE" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      ...domainJson,
      approval: { id: "apr_abcdefghijklmnopqrstuvwx", status: "pending" },
    });
  });

  it("passes a core error on", async () => {
    const fakes = makeFakes({
      removeDomain: async () => ({ ok: false, error: NOT_FOUND.error }),
    });
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`, { method: "DELETE" });
    expect(response.status).toBe(404);
  });

  it("answers 403 for a key without domains:write, even for a bad ID", async () => {
    const fakes = makeFakes({ caller: READER });
    for (const id of [DOMAIN_ID, "nonsense"]) {
      const response = await call(fakes, `/v1/domains/${id}`, { method: "DELETE" });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(MISSING_WRITE);
    }
    expect(fakes.removed).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without calling core", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, "/v1/domains/nonsense", { method: "DELETE" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect(fakes.removed).toEqual([]);
  });

  it("answers 401 without a key", async () => {
    const fakes = makeFakes();
    const response = await call(fakes, `/v1/domains/${DOMAIN_ID}`, {
      method: "DELETE",
      auth: null,
    });
    expect(response.status).toBe(401);
    expect(fakes.removed).toEqual([]);
  });
});
