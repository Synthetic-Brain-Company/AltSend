import type { AuthenticateResult, KeyCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// What the API says when the words of a broadcast were deleted by the retention job (D-128). Core
// decides it. The route only gives it the right status and the usual error shape.
const SECRET = `sk_${"A".repeat(43)}`;
const BCT = `bct_${"a".repeat(24)}`;
const KEY: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["broadcasts:write", "broadcasts:read"],
};
const GONE = {
  ok: false,
  error: {
    code: "broadcast_words_deleted",
    message: "The words of this broadcast were deleted. Write a new draft.",
    field: "id",
  },
};

function makeApp() {
  const deps = {
    maxRequestBytes: 300,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: KEY }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    duplicateBroadcast: async () => GONE,
    previewBroadcast: async () => GONE,
  } as unknown as AppDeps;
  const app = createApp(deps);
  return (path: string, method: string) =>
    app.request(path, { method, headers: { authorization: `Bearer ${SECRET}` } });
}

describe("a broadcast whose words were deleted", () => {
  it.each([
    ["POST", `/v1/broadcasts/${BCT}/duplicate`],
    ["GET", `/v1/broadcasts/${BCT}/preview`],
  ])("answers 409 broadcast_words_deleted for %s %s", async (method, path) => {
    const response = await makeApp()(path, method);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: GONE.error });
  });
});
