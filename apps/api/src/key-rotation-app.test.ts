import type { AuthenticateResult, KeyCaller, RotateKeyInput, RotateKeyResult } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// POST /v1/keys/{id}/rotate, with every other dependency left out (D-117).
const SECRET = `sk_${"A".repeat(43)}`;
const KEY_ID = `key_${"a".repeat(24)}`;
const MANAGER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_manager",
  scopes: ["keys:write"],
};
const NEW_SECRET = `sk_${"B".repeat(43)}`;
const ROTATED: Extract<RotateKeyResult, { ok: true }> = {
  ok: true,
  key: {
    id: `key_${"c".repeat(24)}`,
    name: "Billing agent",
    scopes: ["emails:send"],
    last4: "BBBB",
    approvalMode: "pending_approval",
    dailyWriteLimit: null,
    expiresAt: null,
    secret: NEW_SECRET,
  },
  replaced: { id: KEY_ID, status: "revoked", expiresAt: null },
};

function makeApp(options: { caller?: KeyCaller; rotateKey?: AppDeps["rotateKey"] } = {}) {
  const seen: { caller: KeyCaller; input: RotateKeyInput }[] = [];
  const deps = {
    maxRequestBytes: 300,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? MANAGER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    rotateKey:
      options.rotateKey ??
      (async (caller: KeyCaller, input: RotateKeyInput): Promise<RotateKeyResult> => {
        seen.push({ caller, input });
        return ROTATED;
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, body: string | undefined, auth: string | null = `Bearer ${SECRET}`) =>
    app.request(path, {
      method: "POST",
      headers: {
        ...(auth === null ? {} : { authorization: auth }),
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body }),
    });
  return { seen, call };
}

describe("POST /v1/keys/{id}/rotate", () => {
  it("answers 201 with the new key and secret, and says what became of the old key", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/keys/${KEY_ID}/rotate`, "{}");
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      key: ROTATED.key,
      replaced: { id: KEY_ID, status: "revoked", expiresAt: null },
    });
    expect(seen).toEqual([{ caller: MANAGER, input: { keyId: KEY_ID } }]);
  });

  it("passes the time for the old key to stop as a date, and answers it back", async () => {
    const until = "2027-01-05T10:00:00.000Z";
    const seen: RotateKeyInput[] = [];
    const { call } = makeApp({
      rotateKey: async (_caller, input) => {
        seen.push(input);
        return {
          ...ROTATED,
          replaced: { id: KEY_ID, status: "expiring", expiresAt: new Date(until) },
        };
      },
    });
    const response = await call(
      `/v1/keys/${KEY_ID}/rotate`,
      JSON.stringify({ oldKeyExpiresAt: until }),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      replaced: { id: KEY_ID, status: "expiring", expiresAt: until },
    });
    expect(seen).toEqual([{ keyId: KEY_ID, oldKeyExpiresAt: new Date(until) }]);
  });

  it("refuses a body that is not valid, a field that is not known, and a time that is not a UTC time", async () => {
    const { seen, call } = makeApp();
    const cases: [string | undefined, string][] = [
      [undefined, ""],
      ["not json", ""],
      ["[]", ""],
      [JSON.stringify({ extra: 1 }), "extra"],
      [JSON.stringify({ oldKeyExpiresAt: "tomorrow" }), "oldKeyExpiresAt"],
      [JSON.stringify({ oldKeyExpiresAt: "2027-02-30T10:00:00Z" }), "oldKeyExpiresAt"],
      [JSON.stringify({ oldKeyExpiresAt: 5 }), "oldKeyExpiresAt"],
      [JSON.stringify({ oldKeyExpiresAt: "2027-01-05T10:00:00+02:00" }), "oldKeyExpiresAt"],
    ];
    for (const [body, field] of cases) {
      const response = await call(`/v1/keys/${KEY_ID}/rotate`, body);
      expect(response.status, String(body)).toBe(400);
      const json = (await response.json()) as { error: { code: string; field?: string } };
      expect(json.error.code).toBe("invalid_request");
      if (field !== "") expect(json.error.field).toBe(field);
    }
    expect(seen).toEqual([]);
  });

  it("answers 401 for no key and a wrong key, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call(`/v1/keys/${KEY_ID}/rotate`, "{}", auth);
      expect(response.status, String(auth)).toBe(401);
    }
    expect(seen).toEqual([]);
  });

  it("answers 403 for a key without keys:write, before it looks at the ID or the body", async () => {
    const { seen, call } = makeApp({ caller: { ...MANAGER, scopes: ["keys:read"] } });
    for (const [id, body] of [
      [KEY_ID, "{}"],
      ["nope", "{}"],
      [KEY_ID, "not json"],
    ] as const) {
      const response = await call(`/v1/keys/${id}/rotate`, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    }
    expect(seen).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without a call to core", async () => {
    const { seen, call } = makeApp();
    for (const id of ["nope", "key_short", `key_${"a".repeat(25)}`, `bct_${"a".repeat(24)}`]) {
      const response = await call(`/v1/keys/${id}/rotate`, "{}");
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "key_not_found" } });
    }
    expect(seen).toEqual([]);
  });

  it.each([
    ["key_not_found", 404],
    ["key_not_active", 409],
    ["invalid_key_expiry", 400],
    ["invalid_scopes", 400],
    ["invalid_approval_mode", 400],
    ["invalid_key_limit", 400],
    ["key_limit_reached", 429],
  ] as const)("answers %s from core with %i, in the one error shape", async (code, status) => {
    const { call } = makeApp({
      rotateKey: async () => ({ ok: false, error: { code, message: "Message.", field: "id" } }),
    });
    const response = await call(`/v1/keys/${KEY_ID}/rotate`, "{}");
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Message.", field: "id" } });
  });

  it("answers key_expired with 401 for a key that has expired", async () => {
    const deps = {
      maxRequestBytes: 300,
      authenticate: async (): Promise<AuthenticateResult> => ({
        ok: false,
        error: { code: "key_expired", message: "This API key has expired." },
      }),
    } as unknown as AppDeps;
    const response = await createApp(deps).request("/v1/keys", {
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "key_expired" } });
  });

  it("is not a route for another method", async () => {
    const seen: RotateKeyInput[] = [];
    const deps = {
      maxRequestBytes: 300,
      authenticate: async (): Promise<AuthenticateResult> => ({ ok: true, caller: MANAGER }),
      rotateKey: async (_caller: KeyCaller, input: RotateKeyInput) => {
        seen.push(input);
        return ROTATED;
      },
    } as unknown as AppDeps;
    const app = createApp(deps);
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await app.request(`/v1/keys/${KEY_ID}/rotate`, {
        method,
        headers: { authorization: `Bearer ${SECRET}` },
      });
      expect([404, 405], method).toContain(response.status);
    }
    expect(seen).toEqual([]);
  });
});
