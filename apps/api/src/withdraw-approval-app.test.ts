import type { AuthenticateResult, KeyCaller, WithdrawApprovalResult } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// POST /v1/approvals/{id}/withdraw, with every other dependency left out (D-114).
const SECRET = `sk_${"A".repeat(43)}`;
const APR = `apr_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["approvals:read"],
};
const NO_SCOPE: KeyCaller = { ...WRITER, scopes: ["lists:read"] };

function makeApp(
  options: { caller?: KeyCaller; withdrawApproval?: AppDeps["withdrawApproval"] } = {},
) {
  const seen: unknown[] = [];
  const deps = {
    maxRequestBytes: 300,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    withdrawApproval:
      options.withdrawApproval ??
      (async (_caller, input): Promise<WithdrawApprovalResult> => {
        seen.push(input);
        return { ok: true, status: "withdrawn", changed: true };
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, init: { method: string; auth?: string | null }) =>
    app.request(path, {
      method: init.method,
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
    });
  return { seen, call };
}

describe("POST /v1/approvals/{id}/withdraw", () => {
  it("passes the ID to core and answers 200 with the status and changed", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/approvals/${APR}/withdraw`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: APR, status: "withdrawn", changed: true });
    expect(seen).toEqual([{ approvalId: APR }]);
  });

  it("answers 200 with changed false when it was withdrawn already", async () => {
    const { call } = makeApp({
      withdrawApproval: async () => ({ ok: true, status: "withdrawn", changed: false }),
    });
    const response = await call(`/v1/approvals/${APR}/withdraw`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: APR, status: "withdrawn", changed: false });
  });

  it.each([
    ["approval_not_found", 404],
    ["approval_already_decided", 409],
    ["missing_scope", 403],
  ] as const)("answers %s from core with %i, in the one error shape", async (code, status) => {
    const { call } = makeApp({
      withdrawApproval: async () => ({ ok: false, error: { code, message: "Message." } }),
    });
    const response = await call(`/v1/approvals/${APR}/withdraw`, { method: "POST" });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Message." } });
  });

  it("answers 401 for no key or a wrong key, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call(`/v1/approvals/${APR}/withdraw`, { method: "POST", auth });
      expect(response.status, String(auth)).toBe(401);
    }
    expect(seen).toEqual([]);
  });

  it("answers 403 for a key without the scope, before it looks at the ID, and does not call core", async () => {
    const { seen, call } = makeApp({ caller: NO_SCOPE });
    for (const id of [APR, "nope"]) {
      const response = await call(`/v1/approvals/${id}/withdraw`, { method: "POST" });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    }
    expect(seen).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without a call to core", async () => {
    const { seen, call } = makeApp();
    for (const id of ["nope", "apr_short", `apr_${"a".repeat(25)}`, `key_${"a".repeat(24)}`]) {
      const response = await call(`/v1/approvals/${id}/withdraw`, { method: "POST" });
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: "approval_not_found", field: "id" },
      });
    }
    expect(seen).toEqual([]);
  });

  it("says that POST is allowed on the path, for every other method", async () => {
    const { seen, call } = makeApp();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await call(`/v1/approvals/${APR}/withdraw`, { method });
      expect(response.status, method).toBe(405);
      expect(response.headers.get("allow"), method).toBe("POST");
    }
    expect(seen).toEqual([]);
  });
});

describe("GET /v1/approvals with the new statuses", () => {
  it.each(["expired", "withdrawn"])("accepts the filter status=%s", async (status) => {
    const seen: unknown[] = [];
    const deps = {
      maxRequestBytes: 300,
      authenticate: async (): Promise<AuthenticateResult> => ({ ok: true, caller: WRITER }),
      listApprovals: async (_caller: KeyCaller, input: unknown) => {
        seen.push(input);
        return { ok: true, approvals: [], nextCursor: null };
      },
    } as unknown as AppDeps;
    const response = await createApp(deps).request(`/v1/approvals?status=${status}`, {
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual([{ status }]);
  });

  it("still refuses a status that does not exist", async () => {
    const deps = {
      maxRequestBytes: 300,
      authenticate: async (): Promise<AuthenticateResult> => ({ ok: true, caller: WRITER }),
    } as unknown as AppDeps;
    const response = await createApp(deps).request("/v1/approvals?status=gone", {
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect(response.status).toBe(400);
  });
});
