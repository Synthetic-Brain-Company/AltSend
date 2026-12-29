import type { AuthenticateResult, CancelBroadcastResult, KeyCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// POST /v1/broadcasts/{id}/cancel, with every other dependency left out (D-115).
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:write"],
};
const SENDER_ONLY: KeyCaller = { ...WRITER, scopes: ["broadcasts:send", "broadcasts:read"] };

function makeApp(
  options: { caller?: KeyCaller; cancelBroadcast?: AppDeps["cancelBroadcast"] } = {},
) {
  const seen: unknown[] = [];
  const deps = {
    maxRequestBytes: 300,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    cancelBroadcast:
      options.cancelBroadcast ??
      (async (_caller, input): Promise<CancelBroadcastResult> => {
        seen.push(input);
        return {
          ok: true,
          broadcastId: input.broadcastId,
          status: "cancelled",
          changed: true,
          cancelledEmails: 7,
        };
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (
    path: string,
    init: { method: string; auth?: string | null } = { method: "POST" },
  ) =>
    app.request(path, {
      method: init.method,
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
    });
  return { seen, call };
}

describe("POST /v1/broadcasts/{id}/cancel", () => {
  it("passes the ID to core and answers 200 with the status, changed and the count", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/cancel`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: BCT,
      status: "cancelled",
      changed: true,
      cancelledEmails: 7,
    });
    expect(seen).toEqual([{ broadcastId: BCT }]);
  });

  it("answers 200 with changed false and no emails when it was cancelled already", async () => {
    const { call } = makeApp({
      cancelBroadcast: async (_caller, input) => ({
        ok: true,
        broadcastId: input.broadcastId,
        status: "cancelled",
        changed: false,
        cancelledEmails: 0,
      }),
    });
    const response = await call(`/v1/broadcasts/${BCT}/cancel`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: BCT,
      status: "cancelled",
      changed: false,
      cancelledEmails: 0,
    });
  });

  it.each([
    ["broadcast_not_found", 404],
    ["broadcast_not_sending", 409],
    ["missing_scope", 403],
  ] as const)("answers %s from core with %i, in the one error shape", async (code, status) => {
    const { call } = makeApp({
      cancelBroadcast: async () => ({
        ok: false,
        error: { code, message: "Message.", field: "id" },
      }),
    });
    const response = await call(`/v1/broadcasts/${BCT}/cancel`);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Message.", field: "id" } });
  });

  it("answers 401 for no key or a wrong key, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call(`/v1/broadcasts/${BCT}/cancel`, { method: "POST", auth });
      expect(response.status, String(auth)).toBe(401);
    }
    expect(seen).toEqual([]);
  });

  it("answers 403 for a key without broadcasts:write, before it looks at the ID", async () => {
    const { seen, call } = makeApp({ caller: SENDER_ONLY });
    for (const id of [BCT, "nope"]) {
      const response = await call(`/v1/broadcasts/${id}/cancel`);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    }
    expect(seen).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without a call to core", async () => {
    const { seen, call } = makeApp();
    for (const id of ["nope", "bct_short", `bct_${"a".repeat(25)}`, `apr_${"a".repeat(24)}`]) {
      const response = await call(`/v1/broadcasts/${id}/cancel`);
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: "broadcast_not_found", field: "id" },
      });
    }
    expect(seen).toEqual([]);
  });

  it("is not a route for another method", async () => {
    const { seen, call } = makeApp();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await call(`/v1/broadcasts/${BCT}/cancel`, { method });
      expect([404, 405], method).toContain(response.status);
    }
    expect(seen).toEqual([]);
  });
});

describe("GET /v1/broadcasts with the new status", () => {
  it("accepts the filter status=cancelled", async () => {
    const seen: unknown[] = [];
    const deps = {
      maxRequestBytes: 300,
      authenticate: async (): Promise<AuthenticateResult> => ({
        ok: true,
        caller: { ...WRITER, scopes: ["broadcasts:read"] },
      }),
      listBroadcasts: async (_caller: KeyCaller, input: unknown) => {
        seen.push(input);
        return { ok: true, broadcasts: [], nextCursor: null };
      },
    } as unknown as AppDeps;
    const response = await createApp(deps).request("/v1/broadcasts?status=cancelled", {
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect(response.status).toBe(200);
    expect(seen).toMatchObject([{ status: "cancelled" }]);
  });
});
