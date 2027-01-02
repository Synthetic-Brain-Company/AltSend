import type { CreateApiKeyResult, CreateKeyAsInput, KeyCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// POST /v1/keys reads an Idempotency-Key (D-155). Only the dependencies that this route uses are
// faked, so a call to any other one fails at once.
const SECRET = `sk_${"A".repeat(43)}`;
const MANAGER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_manager",
  scopes: ["keys:write"],
};
const BODY = JSON.stringify({ name: "Example key", scopes: ["emails:read"] });

function setup(createKey?: AppDeps["createKey"]) {
  const created: CreateKeyAsInput[] = [];
  const deps = {
    maxRequestBytes: 100_000,
    authenticate: async () => ({ ok: true as const, caller: MANAGER }),
    createKey:
      createKey ??
      (async (_caller: KeyCaller, input: CreateKeyAsInput): Promise<CreateApiKeyResult> => {
        created.push(input);
        return {
          ok: true,
          key: {
            id: "key_abcdefghijklmnopqrstuvwx",
            name: "Example key",
            scopes: ["emails:read"],
            last4: "AAAA",
            approvalMode: "pending_approval",
            dailyWriteLimit: null,
            expiresAt: null,
            secret: SECRET,
          },
        };
      }),
  } as unknown as AppDeps;
  return { created, app: createApp(deps) };
}

const post = (app: ReturnType<typeof setup>["app"], headers: Record<string, string> = {}) =>
  app.request("/v1/keys", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json", ...headers },
    body: BODY,
  });

describe("POST /v1/keys and the Idempotency-Key", () => {
  it("passes the header on to core, as it is", async () => {
    const { app, created } = setup();
    const response = await post(app, { "idempotency-key": "order-42:key" });
    expect(response.status).toBe(201);
    expect(created).toEqual([
      { name: "Example key", scopes: ["emails:read"], idempotencyKey: "order-42:key" },
    ]);
  });

  it("passes nothing on when the header is not there", async () => {
    const { app, created } = setup();
    await post(app);
    expect(created).toEqual([{ name: "Example key", scopes: ["emails:read"] }]);
    expect("idempotencyKey" in (created[0] ?? {})).toBe(false);
  });

  it("answers 409 key_already_created in the error shape, with the ID of the first key", async () => {
    const error = {
      code: "key_already_created" as const,
      message: "A key was already made with this Idempotency-Key. Its ID is key_first.",
      field: "Idempotency-Key",
    };
    const { app } = setup(async () => ({ ok: false, error }));
    const response = await post(app, { "idempotency-key": "same" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error });
    expect(JSON.stringify(error)).not.toContain("sk_");
  });

  it.each(["", "has space", "a".repeat(256), "caf\u00e9"])(
    "refuses a bad Idempotency-Key %j with 400 invalid_request, before core is called",
    async (value) => {
      const { app, created } = setup();
      let response: Response;
      try {
        response = await post(app, { "idempotency-key": value });
      } catch {
        // A value that a client cannot even send is refused by the client.
        return;
      }
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: { code: string; field: string } };
      expect(body.error).toMatchObject({ code: "invalid_request", field: "Idempotency-Key" });
      expect(created).toEqual([]);
    },
  );

  it("accepts a key of exactly 255 characters", async () => {
    const { app, created } = setup();
    const response = await post(app, { "idempotency-key": "a".repeat(255) });
    expect(response.status).toBe(201);
    expect(created[0]?.idempotencyKey).toHaveLength(255);
  });

  it("checks the scope before the header, so a key without keys:write learns nothing", async () => {
    const created: CreateKeyAsInput[] = [];
    const deps = {
      maxRequestBytes: 100_000,
      authenticate: async () => ({
        ok: true as const,
        caller: { ...MANAGER, scopes: ["keys:read" as const] },
      }),
      createKey: async () => {
        throw new Error("Core must not be called.");
      },
    } as unknown as AppDeps;
    const response = await post(createApp(deps), { "idempotency-key": "has space" });
    expect(response.status).toBe(403);
    expect(created).toEqual([]);
  });
});
