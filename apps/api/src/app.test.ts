import type {
  AuthenticateResult,
  KeyCaller,
  SendAsInput,
  SendTransactionalResult,
} from "@altsend/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AppDeps, createApp, type Job } from "./app.js";

const SECRET = `sk_${"A".repeat(43)}`;
const caller: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:send"],
};
const goodEmail = {
  from: "hello@verified.example.com",
  to: "person@example.org",
  subject: "Example subject",
  text: "Hello.",
};

type Fakes = {
  deps: AppDeps;
  sent: { caller: KeyCaller; input: SendAsInput }[];
  jobs: Job[];
  authenticated: string[];
};

function makeFakes(overrides: Partial<AppDeps> = {}): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as AppDeps,
    sent: [],
    jobs: [],
    authenticated: [],
  };
  fakes.deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret): Promise<AuthenticateResult> => {
      fakes.authenticated.push(secret);
      return secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } };
    },
    send: async (who, input): Promise<SendTransactionalResult> => {
      fakes.sent.push({ caller: who, input });
      return { ok: true, messageId: "msg_example", contactId: "ctc_example", duplicate: false };
    },
    enqueue: async (job) => {
      fakes.jobs.push(job);
    },
    upsertContact: async () => {
      throw new Error("This test does not use the contacts route.");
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
    list: async () => {
      throw new Error("This test does not use the list route.");
    },
    listContacts: async () => {
      throw new Error("This test does not use the contact reads, and it must not list contacts.");
    },
    getContact: async () => {
      throw new Error("This test does not use the contact reads, and it must not read a contact.");
    },
    searchEvents: async () => {
      throw new Error("This test does not use the event search, and it must not search events.");
    },
    listDomains: async () => {
      throw new Error("This test does not use the event search, and it must not list domains.");
    },
    getDomain: async () => {
      throw new Error("This test does not use the event search, and it must not read a domain.");
    },
    getStats: async () => {
      throw new Error("This test does not use the event search, and it must not read stats.");
    },
    listSuppressions: async () => {
      throw new Error(
        "This test does not use the event search, and it must not list suppressions.",
      );
    },
    getStreams: async () => {
      throw new Error("This test does not use the event search, and it must not read streams.");
    },
    listSenders: async () => {
      throw new Error("This test does not use the event search, and it must not list senders.");
    },
    readActivity: async () => {
      throw new Error(
        "This test does not use the event search, and it must not read the activity log.",
      );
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
      throw new Error("This test does not use the event search, and it must not list keys.");
    },
    listConsents: async () => {
      throw new Error(
        "This test does not use the event search, and it must not list consent records.",
      );
    },
    listPauses: async () => {
      throw new Error("This test does not use the event search, and it must not list pauses.");
    },
    getSender: async () => {
      throw new Error("This test does not use the event search, and it must not read a sender.");
    },
    getSuppression: async () => {
      throw new Error(
        "This test does not use the event search, and it must not read a suppression.",
      );
    },
    getKey: async () => {
      throw new Error("This test does not use the event search, and it must not read a key.");
    },
    getActivityEntry: async () => {
      throw new Error(
        "This test does not use the event search, and it must not read an activity entry.",
      );
    },
    getPause: async () => {
      throw new Error("This test does not use the event search, and it must not read a pause.");
    },
    getEvent: async () => {
      throw new Error("This test does not use the event search, and it must not read an event.");
    },
    get: async () => ({
      ok: false,
      error: { code: "message_not_found", message: "No email with this ID.", field: "id" },
    }),
    ...overrides,
  };
  return fakes;
}

const post = (
  fakes: Fakes,
  body: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${SECRET}` },
) =>
  createApp(fakes.deps).request("/v1/emails", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("POST /v1/emails", () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    vi.spyOn(console, "error").mockImplementation((text: string) => {
      logged.push(String(text));
    });
    vi.spyOn(console, "log").mockImplementation((text: string) => {
      logged.push(String(text));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  describe("who is calling", () => {
    it.each([
      ["no Authorization header", {}],
      ["a header with no key", { authorization: "Bearer" }],
      ["another scheme", { authorization: `Basic ${SECRET}` }],
      ["two words after Bearer", { authorization: `Bearer ${SECRET} extra` }],
    ])("answers 401 for %s, and asks nothing else", async (_label, headers) => {
      const fakes = makeFakes();
      const response = await post(fakes, goodEmail, headers);
      expect(response.status).toBe(401);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "invalid_key", field: "Authorization" },
      });
      expect(fakes.authenticated).toEqual([]);
      expect(fakes.sent).toEqual([]);
      expect(fakes.jobs).toEqual([]);
    });

    it("answers 401 for a key we do not know, and never reads the body or sends", async () => {
      const fakes = makeFakes();
      const response = await post(fakes, "this is not even json", {
        authorization: `Bearer sk_${"B".repeat(43)}`,
      });
      expect(response.status).toBe(401);
      expect((await response.json()) as unknown).toMatchObject({ error: { code: "invalid_key" } });
      expect(fakes.sent).toEqual([]);
      expect(fakes.jobs).toEqual([]);
    });

    it("accepts the word Bearer in any letter case", async () => {
      const fakes = makeFakes();
      const response = await post(fakes, goodEmail, { authorization: `bearer ${SECRET}` });
      expect(response.status).toBe(202);
    });

    it("never repeats the key in an answer or a log", async () => {
      const fakes = makeFakes({
        send: async () => {
          throw new Error(`boom ${SECRET}`);
        },
      });
      const response = await post(fakes, goodEmail);
      expect(await response.text()).not.toContain(SECRET);
      expect(logged.join("\n")).not.toContain(SECRET);
    });
  });

  describe("the request", () => {
    it("answers 413 when the declared size is over the limit, without reading it", async () => {
      const fakes = makeFakes();
      const response = await post(fakes, { ...goodEmail, text: "x".repeat(3000) });
      expect(response.status).toBe(413);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "request_too_large" },
      });
      expect(fakes.sent).toEqual([]);
    });

    it("answers 413 when a body with no declared size grows past the limit", async () => {
      const fakes = makeFakes();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const chunk = new TextEncoder().encode("x".repeat(900));
          for (let i = 0; i < 5; i += 1) controller.enqueue(chunk);
          controller.close();
        },
      });
      const request = new Request("http://example.test/v1/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${SECRET}` },
        body: stream,
        // @ts-expect-error Needed by Node to send a stream.
        duplex: "half",
      });
      request.headers.delete("content-length");
      const response = await createApp(fakes.deps).fetch(request);
      expect(response.status).toBe(413);
      expect(fakes.sent).toEqual([]);
    });

    it("accepts a body exactly at the limit", async () => {
      const fakes = makeFakes();
      const body = JSON.stringify(goodEmail);
      fakes.deps.maxRequestBytes = new TextEncoder().encode(body).length;
      expect((await post(fakes, body)).status).toBe(202);
      fakes.deps.maxRequestBytes -= 1;
      expect((await post(fakes, body)).status).toBe(413);
    });

    it("checks a declared Content-Length against the limit, with the limit itself allowed", async () => {
      const fakes = makeFakes();
      const body = JSON.stringify(goodEmail);
      const size = new TextEncoder().encode(body).length;
      const headers = (length: number) => ({
        authorization: `Bearer ${SECRET}`,
        "content-length": String(length),
      });
      fakes.deps.maxRequestBytes = size;
      expect((await post(fakes, body, headers(size))).status).toBe(202);
      fakes.deps.maxRequestBytes = size - 1;
      // The declared size alone is enough to refuse it.
      expect((await post(fakes, body, headers(size))).status).toBe(413);
    });

    it.each([
      ["text that is not JSON", "not json"],
      ["an empty body", ""],
    ])("answers 400 for %s", async (_label, body) => {
      const fakes = makeFakes();
      const response = await post(fakes, body);
      expect(response.status).toBe(400);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "invalid_request" },
      });
      expect(fakes.sent).toEqual([]);
    });

    it.each([
      ["an array", "[]"],
      ["null", "null"],
      ["a number", "5"],
      ["a string", '"hello"'],
    ])("answers 400 when the JSON is %s, and not a JSON object", async (_label, body) => {
      const response = await post(makeFakes(), body);
      expect(response.status).toBe(400);
      const answer = (await response.json()) as { error: { code: string; message: string } };
      expect(answer.error.code).toBe("invalid_request");
      expect(answer.error.message).toContain("must be a JSON object");
    });

    it.each([
      ["a missing to", { ...goodEmail, to: undefined }, "to"],
      ["a missing subject", { ...goodEmail, subject: undefined }, "subject"],
      ["a number for to", { ...goodEmail, to: 5 }, "to"],
      ["a list for text", { ...goodEmail, text: ["a"] }, "text"],
      ["null for html", { ...goodEmail, html: null }, "html"],
      ["a field we do not know", { ...goodEmail, cc: "other@example.org" }, "cc"],
      ["an account ID", { ...goodEmail, accountId: "acc_other" }, "accountId"],
      ["an actor", { ...goodEmail, actor: { type: "system" } }, "actor"],
    ])("answers 400 for %s, and names the field", async (_label, body, field) => {
      const fakes = makeFakes();
      const response = await post(fakes, body);
      expect(response.status).toBe(400);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "invalid_request", field },
      });
      expect(fakes.sent).toEqual([]);
      expect(fakes.jobs).toEqual([]);
    });

    it.each([
      ["has a space", "two words"],
      ["is empty", ""],
      ["is over 255 characters", "k".repeat(256)],
      ["has a character outside ASCII", "clé"],
    ])("answers 400 when the Idempotency-Key %s", async (_label, key) => {
      const fakes = makeFakes();
      const response = await post(fakes, goodEmail, {
        authorization: `Bearer ${SECRET}`,
        "idempotency-key": key,
      });
      expect(response.status).toBe(400);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "invalid_request", field: "Idempotency-Key" },
      });
      expect(fakes.sent).toEqual([]);
    });
  });

  describe("a good request", () => {
    it("saves, queues two IDs, and answers 202 without waiting for SES", async () => {
      const fakes = makeFakes();
      const response = await post(fakes, goodEmail, {
        authorization: `Bearer ${SECRET}`,
        "idempotency-key": "order-1001",
      });
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({
        id: "msg_example",
        status: "queued",
        duplicate: false,
      });
      expect(fakes.sent).toEqual([
        { caller, input: { ...goodEmail, idempotencyKey: "order-1001" } },
      ]);
      expect(fakes.jobs).toEqual([{ accountId: "acc_example", messageId: "msg_example" }]);
    });

    it("sends no idempotency key when the header is absent", async () => {
      const fakes = makeFakes();
      await post(fakes, goodEmail);
      expect(fakes.sent[0]?.input).toEqual(goodEmail);
      expect(fakes.sent[0]?.input).not.toHaveProperty("idempotencyKey");
    });

    it("passes a sender identity, text and html to core", async () => {
      const fakes = makeFakes();
      const email = {
        senderId: "snd_example",
        to: "p@example.org",
        subject: "S",
        text: "T",
        html: "<p>H</p>",
      };
      expect((await post(fakes, email)).status).toBe(202);
      expect(fakes.sent[0]?.input).toEqual(email);
    });

    it("passes a reply-to and tags to core as given (D-134)", async () => {
      const fakes = makeFakes();
      const email = {
        ...goodEmail,
        replyTo: "help@example.com",
        tags: ["receipt", "order"],
      };
      expect((await post(fakes, email)).status).toBe(202);
      expect(fakes.sent[0]?.input).toEqual(email);
    });

    it.each([
      ["a reply-to that is not text", { replyTo: 5 }, "replyTo"],
      ["a reply-to list", { replyTo: ["a@example.com"] }, "replyTo"],
      ["tags that are not a list", { tags: "receipt" }, "tags"],
      ["a tag that is not text", { tags: [1] }, "tags.0"],
      ["a null tag list", { tags: null }, "tags"],
    ])("answers 400 invalid_request for %s, and does not ask core", async (_name, extra, field) => {
      const fakes = makeFakes();
      const response = await post(fakes, { ...goodEmail, ...extra });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "invalid_request", field },
      });
      expect(fakes.sent).toEqual([]);
      expect(fakes.jobs).toEqual([]);
    });

    it("the account in a job is the key's account, never one from the request", async () => {
      const fakes = makeFakes();
      await post(fakes, goodEmail);
      expect(fakes.jobs[0]?.accountId).toBe(caller.accountId);
      expect(fakes.sent[0]?.caller).toBe(caller);
    });

    it("tells a repeat apart, and queues it again on purpose", async () => {
      const fakes = makeFakes({
        send: async () => ({
          ok: true,
          messageId: "msg_first",
          contactId: "ctc_example",
          duplicate: true,
        }),
      });
      const response = await post(fakes, goodEmail, {
        authorization: `Bearer ${SECRET}`,
        "idempotency-key": "order-1001",
      });
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ id: "msg_first", status: "queued", duplicate: true });
      expect(fakes.jobs).toEqual([{ accountId: "acc_example", messageId: "msg_first" }]);
    });

    it("never caches an answer", async () => {
      const ok = await post(makeFakes(), goodEmail);
      expect(ok.headers.get("cache-control")).toBe("no-store");
      const refused = await post(makeFakes(), goodEmail, {});
      expect(refused.headers.get("cache-control")).toBe("no-store");
    });
  });

  describe("when core says no", () => {
    it.each([
      ["missing_scope", 403],
      ["invalid_email", 400],
      ["invalid_subject", 400],
      ["invalid_reply_to", 400],
      ["invalid_tags", 400],
      ["invalid_body", 400],
      ["invalid_sender", 400],
      ["sender_domain_not_allowed", 403],
      ["sender_domain_not_found", 404],
      ["sender_domain_not_verified", 403],
      ["sender_not_found", 404],
      ["sender_not_on_domain", 422],
      ["recipient_suppressed", 422],
      ["stream_paused", 409],
    ] as const)(
      "passes %s on as %i, with core's message and field, and queues nothing",
      async (code, status) => {
        const fakes = makeFakes({
          send: async () => ({ ok: false, error: { code, message: "Core says no.", field: "to" } }),
        });
        const response = await post(fakes, goodEmail);
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual({
          error: { code, message: "Core says no.", field: "to" },
        });
        expect(fakes.jobs).toEqual([]);
      },
    );
  });

  describe("when something fails", () => {
    it("answers 503 when the job cannot be queued, and says to send the same request again", async () => {
      const fakes = makeFakes({
        enqueue: async () => {
          throw new Error("The queue is down for person@example.org.");
        },
      });
      const response = await post(fakes, goodEmail);
      expect(response.status).toBe(503);
      const text = await response.text();
      expect(text).toContain("queue_unavailable");
      expect(text).toContain("same Idempotency-Key");
      expect(text).not.toContain("person@example.org");
      expect(fakes.sent).toHaveLength(1);
    });

    it("answers 500 for an unplanned error, and neither the answer nor the log holds its text", async () => {
      const fakes = makeFakes({
        send: async () => {
          throw new Error("database says person@example.org has a secret body");
        },
      });
      const response = await post(fakes, goodEmail);
      expect(response.status).toBe(500);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "internal_error" },
      });
      expect(logged).toEqual([JSON.stringify({ event: "api_error" })]);
    });
  });

  describe("other routes", () => {
    it("answers 405 with an Allow header for another method on /v1/emails", async () => {
      const response = await createApp(makeFakes().deps).request("/v1/emails", { method: "PUT" });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "method_not_allowed" },
      });
    });

    it("answers 404 in the one error shape for a route we do not have", async () => {
      const response = await createApp(makeFakes().deps).request("/v1/nothing", { method: "POST" });
      expect(response.status).toBe(404);
      expect((await response.json()) as unknown).toMatchObject({ error: { code: "not_found" } });
    });
  });
});
