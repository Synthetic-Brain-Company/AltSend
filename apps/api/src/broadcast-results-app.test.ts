import type { AuthenticateResult, BroadcastResults, KeyCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The results route, with every other dependency left out: a call to one of them fails the test
// (D-107).
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:read"],
};
const WRITER: KeyCaller = { ...READER, scopes: ["broadcasts:write", "broadcasts:send"] };

const RESULTS: BroadcastResults = {
  id: BCT,
  status: "sending",
  recipients: 3,
  counts: { queued: 1, sent: 1, delivered: 0, bounced: 0, complained: 0, failed: 1 },
  failures: [{ code: "recipient_suppressed", count: 1 }],
  engagement: { opened: 1, clicked: 0, likelyMachineOpened: 2, likelyMachineClicked: 1 },
};

function makeApp(
  options: { caller?: KeyCaller; getBroadcastResults?: AppDeps["getBroadcastResults"] } = {},
) {
  const seen = { callers: [] as KeyCaller[], inputs: [] as { broadcastId: string }[] };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? READER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    getBroadcastResults:
      options.getBroadcastResults ??
      (async (caller, input) => {
        seen.callers.push(caller);
        seen.inputs.push(input);
        return { ok: true, results: RESULTS };
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, init: { method?: string; auth?: string | null } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
    });
  return { seen, call };
}

describe("GET /v1/broadcasts/:id/results", () => {
  it("answers 200 with the results, and gives core the ID and the key", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/broadcasts/${BCT}/results`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(RESULTS);
    expect(seen.inputs).toEqual([{ broadcastId: BCT }]);
    expect(seen.callers).toEqual([READER]);
  });

  it("answers 401 with no key or a wrong key, and calls nothing", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer sk_wrong", "Basic abc"]) {
      const response = await call(`/v1/broadcasts/${BCT}/results`, { auth });
      expect(response.status).toBe(401);
    }
    expect(seen.inputs).toEqual([]);
  });

  it("answers 403 for a key without broadcasts:read, before it reads anything", async () => {
    const { seen, call } = makeApp({ caller: WRITER });
    const response = await call(`/v1/broadcasts/${BCT}/results`);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "missing_scope", message: expect.stringContaining("broadcasts:read") },
    });
    expect(seen.inputs).toEqual([]);
  });

  it.each(["bct_short", "x", `${BCT}x`, "bct_%24%24"])(
    "answers 404 for the ID %s, without a database call",
    async (id) => {
      const { seen, call } = makeApp();
      const response = await call(`/v1/broadcasts/${id}/results`);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "broadcast_not_found" } });
      expect(seen.inputs).toEqual([]);
    },
  );

  it("passes on the answer of core when the broadcast is not found", async () => {
    const { call } = makeApp({
      getBroadcastResults: async () => ({
        ok: false,
        error: { code: "broadcast_not_found", message: "No broadcast.", field: "id" },
      }),
    });
    const response = await call(`/v1/broadcasts/${BCT}/results`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "broadcast_not_found", message: "No broadcast.", field: "id" },
    });
  });

  it("does not answer a write method on the route", async () => {
    const { seen, call } = makeApp();
    for (const method of ["POST", "PATCH", "DELETE", "PUT"]) {
      const response = await call(`/v1/broadcasts/${BCT}/results`, { method });
      expect(response.status, method).toBeGreaterThanOrEqual(400);
    }
    expect(seen.inputs).toEqual([]);
  });

  it("does not answer a longer path under the results route", async () => {
    const { seen, call } = makeApp({
      getBroadcastResults: async () => {
        throw new Error("This test must not read results.");
      },
    });
    const response = await call(`/v1/broadcasts/${BCT}/results/extra`);
    expect(response.status).toBe(404);
    expect(seen.inputs).toEqual([]);
  });
});
