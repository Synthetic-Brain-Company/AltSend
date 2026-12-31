import type {
  AuthenticateResult,
  KeyCaller,
  SendBroadcastInput,
  SendBroadcastResult,
} from "@altsend/core";
import { describe, expect, it, vi } from "vitest";
import { type AppDeps, createApp, type Job } from "./app.js";

// The send route, with every other dependency left out: a call to one of them fails the test
// (D-105).
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const SENDER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:send"],
};
const WRITER: KeyCaller = { ...SENDER, scopes: ["broadcasts:write", "broadcasts:read"] };

const saved = (count: number): SendBroadcastResult => ({
  ok: true,
  broadcastId: BCT,
  revision: 3,
  recipients: count,
  messageIds: Array.from({ length: count }, (_, i) => `msg_${i}`),
  skippedByCeiling: 0,
});

function makeApp(
  options: {
    caller?: KeyCaller;
    sendBroadcast?: (caller: KeyCaller, input: SendBroadcastInput) => Promise<SendBroadcastResult>;
    enqueueMarketing?: (jobs: Job[]) => Promise<void>;
  } = {},
) {
  const seen = {
    sent: [] as SendBroadcastInput[],
    callers: [] as KeyCaller[],
    queued: [] as Job[][],
  };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? SENDER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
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
    sendBroadcast:
      options.sendBroadcast ??
      (async (caller, input) => {
        seen.callers.push(caller);
        seen.sent.push(input);
        return saved(2);
      }),
    enqueueMarketing:
      options.enqueueMarketing ??
      (async (jobs) => {
        seen.queued.push(jobs);
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (
    path: string,
    init: { method?: string; auth?: string | null; body?: string } = {},
  ) =>
    app.request(path, {
      method: init.method ?? "POST",
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
      ...(init.body === undefined ? {} : { body: init.body }),
    });
  return { seen, call };
}

describe("POST /v1/broadcasts/:id/send", () => {
  it("answers 202, gives core the ID and the key, and queues each saved email for the account", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/send`);
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      id: BCT,
      revision: 3,
      status: "sending",
      recipients: 2,
      // D-131: how many people the marketing ceiling left out. The fake gives 0.
      skippedByCeiling: 0,
      queued: true,
    });
    expect(seen.sent).toEqual([{ broadcastId: BCT }]);
    expect(seen.callers).toEqual([SENDER]);
    expect(seen.queued).toEqual([
      [
        { accountId: "acc_example", messageId: "msg_0" },
        { accountId: "acc_example", messageId: "msg_1" },
      ],
    ]);
  });

  it("does not read the body: a body cannot change what is sent", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/send`, {
      body: JSON.stringify({ subject: "Other", listId: "lst_x", broadcastId: "bct_other" }),
    });
    expect(response.status).toBe(202);
    expect(seen.sent).toEqual([{ broadcastId: BCT }]);
  });

  it("still answers 202 when the queue fails, and says the emails are not queued", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { call } = makeApp({
      enqueueMarketing: async () => {
        throw new Error("queue down");
      },
    });
    const response = await call(`/v1/broadcasts/${BCT}/send`);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      status: "sending",
      recipients: 2,
      queued: false,
    });
    // The log names the broadcast and nothing else: no address, no text, no error text.
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toBe(
      JSON.stringify({ event: "marketing_queue_failed", broadcastId: BCT }),
    );
    error.mockRestore();
  });

  it("answers 403 without broadcasts:send, and does not call core or the queue", async () => {
    const { seen, call } = makeApp({ caller: WRITER });
    const response = await call(`/v1/broadcasts/${BCT}/send`);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: {
        code: "missing_scope",
        message: "This API key cannot send broadcasts. Use a key with the broadcasts:send scope.",
      },
    });
    expect(seen.sent).toEqual([]);
    expect(seen.queued).toEqual([]);
  });

  it("answers 401 without a key and with a wrong key", async () => {
    const { seen, call } = makeApp();
    expect((await call(`/v1/broadcasts/${BCT}/send`, { auth: null })).status).toBe(401);
    expect((await call(`/v1/broadcasts/${BCT}/send`, { auth: "Bearer x" })).status).toBe(401);
    expect(seen.sent).toEqual([]);
  });

  it.each(["bct_short", "lst_aaaaaaaaaaaaaaaaaaaaaaaa", "x", `${BCT}x`])(
    "answers 404 for the ID %s, before core",
    async (id) => {
      const { seen, call } = makeApp();
      const response = await call(`/v1/broadcasts/${id}/send`);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "broadcast_not_found" } });
      expect(seen.sent).toEqual([]);
    },
  );

  it.each([
    ["approval_required", 409],
    ["broadcast_not_draft", 409],
    ["broadcast_no_recipients", 409],
    ["broadcast_not_found", 404],
    ["sender_domain_not_verified", 403],
    ["stream_paused", 409],
    ["key_limit_reached", 429],
    ["key_paused", 403],
  ] as const)(
    "passes the core error %s on as status %s and queues nothing",
    async (code, status) => {
      const error = { code, message: "Example." };
      const { seen, call } = makeApp({ sendBroadcast: async () => ({ ok: false, error }) });
      const response = await call(`/v1/broadcasts/${BCT}/send`);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
      expect(seen.queued).toEqual([]);
    },
  );

  it("has no GET route for the send", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/send`, { method: "GET" });
    expect(response.status).toBe(404);
    expect(seen.sent).toEqual([]);
  });
});
