import type {
  AuthenticateResult,
  ChangeBroadcastResult,
  KeyCaller,
  ListBroadcastsInput,
  ListBroadcastsResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The route that pulls back a send time, and the filter `schedule` on the list (D-130), with
// every other dependency left out: a call to anything else fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const TIME = new Date("2026-12-31T10:00:00.000Z");
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:write", "broadcasts:read"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["broadcasts:read"] };
const SENDER_ONLY: KeyCaller = { ...WRITER, scopes: ["broadcasts:send"] };

const broadcast = {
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
  revision: 2,
  createdAt: TIME,
  updatedAt: TIME,
  bodyText: "Text",
  bodyHtml: null,
};

function makeApp(
  options: { caller?: KeyCaller; pulled?: ChangeBroadcastResult; list?: ListBroadcastsResult } = {},
) {
  const seen = { pulled: [] as string[], lists: [] as ListBroadcastsInput[] };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    pullBackSendTime: async (
      _who: KeyCaller,
      input: { broadcastId: string },
    ): Promise<ChangeBroadcastResult> => {
      seen.pulled.push(input.broadcastId);
      return options.pulled ?? { ok: true, changed: true, broadcast };
    },
    listBroadcasts: async (
      _who: KeyCaller,
      input: ListBroadcastsInput,
    ): Promise<ListBroadcastsResult> => {
      seen.lists.push(input);
      return options.list ?? { ok: true, broadcasts: [], nextCursor: null };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, init: { method?: string; auth?: string | null } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
    });
  return { seen, call };
}

describe("DELETE /v1/broadcasts/{id}/schedule", () => {
  const path = `/v1/broadcasts/${BCT}/schedule`;

  it("answers 200 with the draft and changed true", async () => {
    const { call, seen } = makeApp();
    const response = await call(path, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: BCT,
      status: "draft",
      scheduleApproved: false,
      revision: 2,
      changed: true,
    });
    expect(seen.pulled).toEqual([BCT]);
  });

  it("answers changed false when nothing was armed", async () => {
    const { call } = makeApp({ pulled: { ok: true, changed: false, broadcast } });
    const response = await call(path, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ changed: false });
  });

  it("answers 401 without a good key, and does not call core", async () => {
    const { call, seen } = makeApp();
    expect((await call(path, { method: "DELETE", auth: null })).status).toBe(401);
    expect((await call(path, { method: "DELETE", auth: "Bearer nope" })).status).toBe(401);
    expect(seen.pulled).toEqual([]);
  });

  it("answers 403 without broadcasts:write (also for a key that can only send), and does not call core", async () => {
    for (const caller of [READER, SENDER_ONLY]) {
      const { call, seen } = makeApp({ caller });
      const response = await call(path, { method: "DELETE" });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "missing_scope", message: expect.stringContaining("broadcasts:write") },
      });
      expect(seen.pulled).toEqual([]);
    }
  });

  it("answers 404 for an ID that is not an ID, and does not call core", async () => {
    const { call, seen } = makeApp();
    expect((await call("/v1/broadcasts/nope/schedule", { method: "DELETE" })).status).toBe(404);
    expect(seen.pulled).toEqual([]);
  });

  it("passes an error of core on, with its status", async () => {
    for (const [code, status] of [
      ["broadcast_not_found", 404],
      ["broadcast_not_draft", 409],
      ["key_limit_reached", 429],
    ] as const) {
      const error = { code, message: "Example." };
      const { call } = makeApp({ pulled: { ok: false, error } });
      const response = await call(path, { method: "DELETE" });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
    }
  });

  it("has no other method on the route", async () => {
    const { call } = makeApp();
    const response = await call(path, { method: "PATCH" });
    expect(response.status).toBe(404);
  });
});

describe("GET /v1/broadcasts with the filter schedule", () => {
  it.each(["none", "needs_approval", "armed"] as const)("passes %s on to core", async (value) => {
    const { call, seen } = makeApp();
    const response = await call(`/v1/broadcasts?schedule=${value}`);
    expect(response.status).toBe(200);
    expect(seen.lists).toEqual([{ schedule: value }]);
  });

  it("leaves the filter out when it is not asked for", async () => {
    const { call, seen } = makeApp();
    await call("/v1/broadcasts");
    expect(seen.lists).toEqual([{}]);
  });

  it.each(["armed,none", "ARMED", "yes", ""])("answers 400 for the value %j", async (value) => {
    const { call, seen } = makeApp();
    const response = await call(`/v1/broadcasts?schedule=${encodeURIComponent(value)}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", message: expect.stringContaining("schedule") },
    });
    expect(seen.lists).toEqual([]);
  });

  it("works together with the other filters", async () => {
    const { call, seen } = makeApp();
    await call(`/v1/broadcasts?schedule=armed&status=draft&limit=5`);
    expect(seen.lists).toEqual([{ schedule: "armed", status: "draft", limit: 5 }]);
  });
});
