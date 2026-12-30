import type {
  AuthenticateResult,
  ChangeKeyResult,
  ChangeKeySettingsInput,
  CreateApiKeyResult,
  CreateKeyAsInput,
  GetKeyResult,
  KeyCaller,
  KeyRead,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// PATCH /v1/keys/{id}, and the time to stop (`expiresAt`) on the key routes (D-118). Every other
// dependency is left out, so a route that calls one fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const KEY_ID = `key_${"a".repeat(24)}`;
const MANAGER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_manager",
  scopes: ["keys:write", "keys:read"],
};
const STOP = "2027-01-05T10:00:00.000Z";
const KEY: KeyRead = {
  id: KEY_ID,
  name: "Support agent",
  last4: "ab12",
  scopes: ["emails:read"],
  createdAt: new Date("2026-12-22T09:00:09.000Z"),
  revokedAt: null,
  pausedAt: null,
  approvalMode: "pending_approval",
  dailyWriteLimit: null,
  expiresAt: new Date(STOP),
};
const KEY_JSON = {
  ...KEY,
  createdAt: "2026-12-22T09:00:09.000Z",
  expiresAt: STOP,
};

function makeApp(
  options: {
    caller?: KeyCaller;
    changeKey?: AppDeps["changeKey"];
    createKey?: AppDeps["createKey"];
    getKey?: AppDeps["getKey"];
  } = {},
) {
  const changes: { caller: KeyCaller; input: ChangeKeySettingsInput }[] = [];
  const created: CreateKeyAsInput[] = [];
  const deps = {
    maxRequestBytes: 300,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? MANAGER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    changeKey:
      options.changeKey ??
      (async (caller: KeyCaller, input: ChangeKeySettingsInput): Promise<ChangeKeyResult> => {
        changes.push({ caller, input });
        return { ok: true, changed: true, key: KEY };
      }),
    createKey:
      options.createKey ??
      (async (_caller: KeyCaller, input: CreateKeyAsInput): Promise<CreateApiKeyResult> => {
        created.push(input);
        return {
          ok: true,
          key: {
            id: KEY_ID,
            name: input.name,
            scopes: ["emails:read"],
            last4: "ab12",
            approvalMode: "pending_approval",
            dailyWriteLimit: null,
            expiresAt: input.expiresAt ?? null,
            secret: `sk_${"B".repeat(43)}`,
          },
        };
      }),
    getKey:
      options.getKey ??
      (async (): Promise<GetKeyResult> => {
        return { ok: true, key: KEY };
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const send = (
    method: string,
    path: string,
    body: string | undefined,
    auth: string | null = `Bearer ${SECRET}`,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(auth === null ? {} : { authorization: auth }),
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body }),
    });
  return {
    changes,
    created,
    send,
    patch: (path: string, body: string | undefined, auth?: string | null) =>
      send("PATCH", path, body, auth),
  };
}

describe("PATCH /v1/keys/{id}", () => {
  it("passes a new name to core and answers 200 with the key and whether it changed", async () => {
    const { changes, patch } = makeApp();
    const response = await patch(`/v1/keys/${KEY_ID}`, JSON.stringify({ name: "Renamed" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...KEY_JSON, changed: true });
    expect(changes).toEqual([{ caller: MANAGER, input: { keyId: KEY_ID, name: "Renamed" } }]);
  });

  it("passes the stop time as a date", async () => {
    const { changes, patch } = makeApp();
    const response = await patch(`/v1/keys/${KEY_ID}`, JSON.stringify({ expiresAt: STOP }));
    expect(response.status).toBe(200);
    expect(changes).toEqual([
      { caller: MANAGER, input: { keyId: KEY_ID, expiresAt: new Date(STOP) } },
    ]);
  });

  it("passes the name and the stop time together, and says changed false when core says so", async () => {
    const seen: ChangeKeySettingsInput[] = [];
    const { patch } = makeApp({
      changeKey: async (_caller, input) => {
        seen.push(input);
        return { ok: true, changed: false, key: KEY };
      },
    });
    const response = await patch(
      `/v1/keys/${KEY_ID}`,
      JSON.stringify({ name: "Same", expiresAt: STOP }),
    );
    expect(await response.json()).toMatchObject({ changed: false });
    expect(seen).toEqual([{ keyId: KEY_ID, name: "Same", expiresAt: new Date(STOP) }]);
  });

  it("refuses a body with no field, a body that is not valid, and a field that is not known", async () => {
    const { changes, patch } = makeApp();
    const cases: [string | undefined, string][] = [
      [undefined, ""],
      ["not json", ""],
      ["[]", ""],
      ["{}", ""],
      [JSON.stringify({ extra: 1 }), "extra"],
      // A key cannot change what it may do, how it asks for approval, or how much it may change.
      [JSON.stringify({ name: "A", scopes: ["emails:read"] }), "scopes"],
      [JSON.stringify({ name: "A", approvalMode: "pending_approval" }), "approvalMode"],
      [JSON.stringify({ name: "A", dailyWriteLimit: 5 }), "dailyWriteLimit"],
      [JSON.stringify({ name: "A", pausedAt: null }), "pausedAt"],
      [JSON.stringify({ name: "A", revokedAt: null }), "revokedAt"],
      [JSON.stringify({ name: "A", id: KEY_ID }), "id"],
      [JSON.stringify({ name: 5 }), "name"],
      [JSON.stringify({ name: null }), "name"],
      [JSON.stringify({ expiresAt: null }), "expiresAt"],
      [JSON.stringify({ expiresAt: "tomorrow" }), "expiresAt"],
      [JSON.stringify({ expiresAt: "2027-02-30T10:00:00Z" }), "expiresAt"],
      [JSON.stringify({ expiresAt: "2027-01-05T10:00:00+02:00" }), "expiresAt"],
      [JSON.stringify({ expiresAt: 5 }), "expiresAt"],
    ];
    for (const [body, field] of cases) {
      const response = await patch(`/v1/keys/${KEY_ID}`, body);
      expect(response.status, String(body)).toBe(400);
      const json = (await response.json()) as { error: { code: string; field?: string } };
      expect(json.error.code, String(body)).toBe("invalid_request");
      if (field !== "") expect(json.error.field, String(body)).toBe(field);
    }
    expect(changes).toEqual([]);
  });

  it("answers 413 for a body that is too big", async () => {
    const { changes, patch } = makeApp();
    const response = await patch(`/v1/keys/${KEY_ID}`, JSON.stringify({ name: "x".repeat(400) }));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "request_too_large" } });
    expect(changes).toEqual([]);
  });

  it("answers 401 for no key and a wrong key, and does not call core", async () => {
    const { changes, patch } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await patch(`/v1/keys/${KEY_ID}`, JSON.stringify({ name: "A" }), auth);
      expect(response.status, String(auth)).toBe(401);
    }
    expect(changes).toEqual([]);
  });

  it("answers 403 for a key without keys:write, before it looks at the ID or the body", async () => {
    const { changes, patch } = makeApp({ caller: { ...MANAGER, scopes: ["keys:read"] } });
    for (const [id, body] of [
      [KEY_ID, JSON.stringify({ name: "A" })],
      ["nope", JSON.stringify({ name: "A" })],
      [KEY_ID, "not json"],
    ] as const) {
      const response = await patch(`/v1/keys/${id}`, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    }
    expect(changes).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without a call to core", async () => {
    const { changes, patch } = makeApp();
    for (const id of ["nope", "key_short", `key_${"a".repeat(25)}`, `bct_${"a".repeat(24)}`]) {
      const response = await patch(`/v1/keys/${id}`, JSON.stringify({ name: "A" }));
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "key_not_found" } });
    }
    expect(changes).toEqual([]);
  });

  it.each([
    ["key_not_found", 404],
    ["key_not_active", 409],
    ["invalid_key_expiry", 400],
    ["invalid_key_name", 400],
    ["key_limit_reached", 429],
  ] as const)("answers %s from core with %i, in the one error shape", async (code, status) => {
    const { patch } = makeApp({
      changeKey: async () => ({ ok: false, error: { code, message: "Message.", field: "id" } }),
    });
    const response = await patch(`/v1/keys/${KEY_ID}`, JSON.stringify({ name: "A" }));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Message.", field: "id" } });
  });

  it("is on this path only for PATCH, GET and DELETE: PUT and POST get the no-such-route answer", async () => {
    const { changes, send } = makeApp();
    for (const method of ["PUT", "POST"]) {
      const response = await send(method, `/v1/keys/${KEY_ID}`, JSON.stringify({ name: "A" }));
      expect(response.status, method).toBe(404);
    }
    expect(changes).toEqual([]);
  });
});

describe("POST /v1/keys with a time to stop", () => {
  it("passes the stop time as a date and answers it back", async () => {
    const { created, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/keys",
      JSON.stringify({ name: "Contractor", scopes: ["emails:read"], expiresAt: STOP }),
    );
    expect(response.status).toBe(201);
    expect(created).toEqual([
      { name: "Contractor", scopes: ["emails:read"], expiresAt: new Date(STOP) },
    ]);
    expect(await response.json()).toMatchObject({ expiresAt: STOP });
  });

  it("passes no time when none is given, and answers null", async () => {
    const { created, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/keys",
      JSON.stringify({ name: "Forever", scopes: ["emails:read"] }),
    );
    expect(created).toEqual([{ name: "Forever", scopes: ["emails:read"] }]);
    expect(await response.json()).toMatchObject({ expiresAt: null });
  });

  it("refuses a time that is not a UTC time, and a null time", async () => {
    const { created, send } = makeApp();
    for (const expiresAt of ["tomorrow", "2027-02-30T10:00:00Z", 5, null]) {
      const response = await send(
        "POST",
        "/v1/keys",
        JSON.stringify({ name: "A", scopes: ["emails:read"], expiresAt }),
      );
      expect(response.status, String(expiresAt)).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: "invalid_request", field: "expiresAt" },
      });
    }
    expect(created).toEqual([]);
  });

  it("answers invalid_key_expiry from core with 400", async () => {
    const { send } = makeApp({
      createKey: async () => ({
        ok: false,
        error: { code: "invalid_key_expiry", message: "Message.", field: "expiresAt" },
      }),
    });
    const response = await send(
      "POST",
      "/v1/keys",
      JSON.stringify({ name: "A", scopes: ["emails:read"], expiresAt: STOP }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_key_expiry", message: "Message.", field: "expiresAt" },
    });
  });
});

describe("GET /v1/keys/{id} shows the stop time", () => {
  it("gives expiresAt as a UTC time, or null", async () => {
    const { send } = makeApp();
    const timed = await send("GET", `/v1/keys/${KEY_ID}`, undefined);
    expect(await timed.json()).toMatchObject({ expiresAt: STOP });
    const { send: sendPlain } = makeApp({
      getKey: async () => ({ ok: true, key: { ...KEY, expiresAt: null } }),
    });
    const plain = await sendPlain("GET", `/v1/keys/${KEY_ID}`, undefined);
    expect(await plain.json()).toMatchObject({ expiresAt: null });
  });
});
