import type { AuthenticateResult, KeyCaller, ScheduleBroadcastResult } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// POST /v1/broadcasts/{id}/schedule, and the send time on a draft (D-127), with every other
// dependency left out.
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const SENDER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:send"],
};
const WRITER: KeyCaller = { ...SENDER, scopes: ["broadcasts:write", "broadcasts:read"] };
const TIME = new Date("2031-01-01T09:00:00.000Z");

type Options = {
  caller?: KeyCaller;
  scheduleBroadcast?: AppDeps["scheduleBroadcast"];
  createBroadcast?: AppDeps["createBroadcast"];
  updateBroadcast?: AppDeps["updateBroadcast"];
};

function makeApp(options: Options = {}) {
  const seen: { schedule: unknown[]; create: unknown[]; update: unknown[] } = {
    schedule: [],
    create: [],
    update: [],
  };
  const sample = {
    id: BCT,
    name: "News",
    senderId: `snd_${"a".repeat(24)}`,
    subject: "Subject",
    listId: null,
    segmentId: null,
    scheduledFor: TIME,
    scheduleApproved: false,
    wordsDeleted: false,
    status: "draft" as const,
    revision: 1,
    createdAt: TIME,
    updatedAt: TIME,
    bodyText: "Text",
    bodyHtml: null,
  };
  const deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? SENDER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    scheduleBroadcast:
      options.scheduleBroadcast ??
      (async (_caller, input): Promise<ScheduleBroadcastResult> => {
        seen.schedule.push(input);
        return {
          ok: true,
          changed: true,
          broadcastId: input.broadcastId,
          revision: 3,
          scheduledFor: TIME,
        };
      }),
    createBroadcast:
      options.createBroadcast ??
      (async (_caller, input) => {
        seen.create.push(input);
        return { ok: true as const, created: true, broadcast: sample };
      }),
    updateBroadcast:
      options.updateBroadcast ??
      (async (_caller, input) => {
        seen.update.push(input);
        return { ok: true as const, changed: true, broadcast: sample };
      }),
    sendBroadcast: async () => {
      throw new Error("The schedule route must not send.");
    },
    enqueueMarketing: async () => {
      throw new Error("The schedule route must not use the queue.");
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (
    path: string,
    init: { method?: string; auth?: string | null; body?: unknown } = {},
  ) =>
    app.request(path, {
      method: init.method ?? "POST",
      headers: {
        ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { seen, call };
}

describe("POST /v1/broadcasts/{id}/schedule", () => {
  it("passes the ID to core and answers 202 with the time", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/schedule`);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      id: BCT,
      revision: 3,
      scheduledFor: TIME.toISOString(),
      changed: true,
    });
    expect(seen.schedule).toEqual([{ broadcastId: BCT }]);
  });

  it("answers 200 and changed false when it was armed already", async () => {
    const { call } = makeApp({
      scheduleBroadcast: async (_caller, input) => ({
        ok: true,
        changed: false,
        broadcastId: input.broadcastId,
        revision: 3,
        scheduledFor: TIME,
      }),
    });
    const response = await call(`/v1/broadcasts/${BCT}/schedule`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ changed: false });
  });

  it("needs the send scope, and the write scope is not enough", async () => {
    const { seen, call } = makeApp({ caller: WRITER });
    const response = await call(`/v1/broadcasts/${BCT}/schedule`);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    expect(seen.schedule).toEqual([]);
  });

  it("needs a key", async () => {
    const { seen, call } = makeApp();
    expect((await call(`/v1/broadcasts/${BCT}/schedule`, { auth: null })).status).toBe(401);
    expect((await call(`/v1/broadcasts/${BCT}/schedule`, { auth: "Bearer sk_wrong" })).status).toBe(
      401,
    );
    expect(seen.schedule).toEqual([]);
  });

  it("answers 404 for an ID that is not an ID, without asking core", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/broadcasts/not-an-id/schedule");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "broadcast_not_found" } });
    expect(seen.schedule).toEqual([]);
  });

  it.each([
    ["approval_required", 409],
    ["broadcast_not_draft", 409],
    ["broadcast_not_found", 404],
    ["invalid_broadcast", 400],
    ["sender_domain_not_verified", 403],
    ["broadcast_scheduled", 409],
    ["key_limit_reached", 429],
  ] as const)("shows the error %s as status %i", async (code, status) => {
    const { call } = makeApp({
      scheduleBroadcast: async () => ({ ok: false, error: { code, message: "Example." } }),
    });
    const response = await call(`/v1/broadcasts/${BCT}/schedule`);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Example." } });
  });

  it("never uses the queue and never sends", async () => {
    // The fakes of sendBroadcast and enqueueMarketing throw. If the route reached them, it would
    // answer 500.
    const { call } = makeApp();
    expect((await call(`/v1/broadcasts/${BCT}/schedule`)).status).toBe(202);
  });

  it("answers 405 for another method", async () => {
    const { call } = makeApp();
    // D-130: DELETE on this path pulls back a send time now, so it has its own test file.
    for (const method of ["GET", "PUT"]) {
      const response = await call(`/v1/broadcasts/${BCT}/schedule`, { method });
      expect([404, 405]).toContain(response.status);
    }
  });
});

describe("the send time on a draft", () => {
  it("is passed on create and on update, as the text that came in", async () => {
    const { seen, call } = makeApp({ caller: WRITER });
    const created = await call("/v1/broadcasts", {
      body: {
        name: "News",
        senderId: `snd_${"a".repeat(24)}`,
        subject: "S",
        bodyText: "T",
        scheduledFor: "2031-01-01T09:00:00Z",
      },
    });
    expect(created.status).toBe(201);
    expect(seen.create[0]).toMatchObject({ scheduledFor: "2031-01-01T09:00:00Z" });
    const updated = await call(`/v1/broadcasts/${BCT}`, {
      method: "PATCH",
      body: { scheduledFor: null },
    });
    expect(updated.status).toBe(200);
    expect(seen.update[0]).toEqual({ broadcastId: BCT, scheduledFor: null });
  });

  it("is not passed when it is left out", async () => {
    const { seen, call } = makeApp({ caller: WRITER });
    await call(`/v1/broadcasts/${BCT}`, { method: "PATCH", body: { name: "New name" } });
    expect(seen.update[0]).toEqual({ broadcastId: BCT, name: "New name" });
  });

  it("refuses a time that is not text, and a field it does not know", async () => {
    const { seen, call } = makeApp({ caller: WRITER });
    const bad = await call(`/v1/broadcasts/${BCT}`, { method: "PATCH", body: { scheduledFor: 5 } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "invalid_request" } });
    const extra = await call(`/v1/broadcasts/${BCT}`, {
      method: "PATCH",
      body: { scheduleApproved: true },
    });
    expect(extra.status).toBe(400);
    expect(seen.update).toEqual([]);
  });

  it("shows the time and the flag in the answer", async () => {
    const { call } = makeApp({ caller: WRITER });
    const response = await call(`/v1/broadcasts/${BCT}`, {
      method: "PATCH",
      body: { name: "News" },
    });
    expect(await response.json()).toMatchObject({
      scheduledFor: TIME.toISOString(),
      scheduleApproved: false,
    });
  });
});
