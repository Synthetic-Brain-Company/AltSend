import type {
  AuthenticateResult,
  BlockAddressResult,
  KeyCaller,
  SuppressionRead,
  UnsubscribeContactResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The two address control routes, with every other dependency left out: a call to one of them
// fails the test (D-108).
const SECRET = `sk_${"A".repeat(43)}`;
const CTC = `ctc_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["contacts:write"],
};

const SUPPRESSION: SuppressionRead = {
  id: `sup_${"a".repeat(24)}`,
  email: "blocked@example.org",
  reason: "manual",
  scope: "all",
  createdAt: new Date("2026-12-29T09:00:00.000Z"),
};
const SUPPRESSION_JSON = { ...SUPPRESSION, createdAt: "2026-12-29T09:00:00.000Z" };

type Seen = {
  blocks: { caller: KeyCaller; input: { email: string } }[];
  unsubscribes: { caller: KeyCaller; input: { contactId: string } }[];
};

function makeApp(
  options: {
    caller?: KeyCaller;
    blockAddress?: AppDeps["blockAddress"];
    unsubscribeContact?: AppDeps["unsubscribeContact"];
  } = {},
) {
  const seen: Seen = { blocks: [], unsubscribes: [] };
  const deps = {
    maxRequestBytes: 200,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    blockAddress:
      options.blockAddress ??
      (async (caller, input): Promise<BlockAddressResult> => {
        seen.blocks.push({ caller, input });
        return { ok: true, suppression: SUPPRESSION, created: true };
      }),
    unsubscribeContact:
      options.unsubscribeContact ??
      (async (caller, input): Promise<UnsubscribeContactResult> => {
        seen.unsubscribes.push({ caller, input });
        return { ok: true, suppression: { ...SUPPRESSION, reason: "unsubscribe" }, created: true };
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (
    path: string,
    init: { method?: string; auth?: string | null; body?: string } = {},
  ) =>
    app.request(path, {
      method: init.method ?? "POST",
      headers: {
        ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
        "content-type": "application/json",
      },
      ...(init.body === undefined ? {} : { body: init.body }),
    });
  return { seen, call };
}

describe("POST /v1/suppressions", () => {
  it("passes the address to core and answers 201 with the suppression when it was created", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/suppressions", {
      body: JSON.stringify({ email: "Blocked@Example.org" }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(SUPPRESSION_JSON);
    expect(seen.blocks).toEqual([{ caller: WRITER, input: { email: "Blocked@Example.org" } }]);
  });

  it("answers 200 when the address was already blocked", async () => {
    const { call } = makeApp({
      blockAddress: async () => ({ ok: true, suppression: SUPPRESSION, created: false }),
    });
    const response = await call("/v1/suppressions", { body: JSON.stringify({ email: "a@b.co" }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(SUPPRESSION_JSON);
  });

  it("answers the error of core with its status, in the one error shape", async () => {
    const { call } = makeApp({
      blockAddress: async () => ({
        ok: false,
        error: { code: "missing_scope", message: "No scope." },
      }),
    });
    const response = await call("/v1/suppressions", { body: JSON.stringify({ email: "a@b.co" }) });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: "missing_scope", message: "No scope." },
    });
  });

  it("answers invalid_email with 400 and the field", async () => {
    const { call } = makeApp({
      blockAddress: async () => ({
        ok: false,
        error: { code: "invalid_email", message: "Bad.", field: "email" },
      }),
    });
    const response = await call("/v1/suppressions", { body: JSON.stringify({ email: "x" }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_email", message: "Bad.", field: "email" },
    });
  });

  it("answers 401 without a key, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call("/v1/suppressions", {
        auth,
        body: JSON.stringify({ email: "a@b.co" }),
      });
      expect(response.status, String(auth)).toBe(401);
    }
    expect(seen.blocks).toEqual([]);
  });

  it.each([
    ["no body", undefined],
    ["not JSON", "{"],
    ["an array", "[]"],
    ["no email", "{}"],
    ["an email that is not text", JSON.stringify({ email: 5 })],
    ["an extra field", JSON.stringify({ email: "a@b.co", reason: "bounce" })],
  ])("refuses %s and does not call core", async (_name, body) => {
    const { seen, call } = makeApp();
    const response = await call("/v1/suppressions", body === undefined ? {} : { body });
    expect(response.status).toBe(400);
    expect(seen.blocks).toEqual([]);
  });

  it("refuses a body that is too big", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/suppressions", {
      body: JSON.stringify({ email: `${"a".repeat(300)}@example.org` }),
    });
    expect(response.status).toBe(413);
    expect(seen.blocks).toEqual([]);
  });

  it("says which methods the path takes", async () => {
    const { call } = makeApp();
    const response = await call("/v1/suppressions", { method: "DELETE" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
  });
});

describe("POST /v1/contacts/{id}/unsubscribe", () => {
  it("passes the contact ID to core and answers 201 with the suppression", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/contacts/${CTC}/unsubscribe`);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ...SUPPRESSION_JSON, reason: "unsubscribe" });
    expect(seen.unsubscribes).toEqual([{ caller: WRITER, input: { contactId: CTC } }]);
  });

  it("answers 200 when the contact was already unsubscribed", async () => {
    const { call } = makeApp({
      unsubscribeContact: async () => ({ ok: true, suppression: SUPPRESSION, created: false }),
    });
    const response = await call(`/v1/contacts/${CTC}/unsubscribe`);
    expect(response.status).toBe(200);
  });

  it("answers contact_not_found with 404", async () => {
    const { call } = makeApp({
      unsubscribeContact: async () => ({
        ok: false,
        error: { code: "contact_not_found", message: "No contact.", field: "id" },
      }),
    });
    const response = await call(`/v1/contacts/${CTC}/unsubscribe`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "contact_not_found", message: "No contact.", field: "id" },
    });
  });

  it("answers missing_scope with 403", async () => {
    const { call } = makeApp({
      unsubscribeContact: async () => ({
        ok: false,
        error: { code: "missing_scope", message: "No scope." },
      }),
    });
    expect((await call(`/v1/contacts/${CTC}/unsubscribe`)).status).toBe(403);
  });

  it("answers 401 without a key, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer wrong"]) {
      const response = await call(`/v1/contacts/${CTC}/unsubscribe`, { auth });
      expect(response.status, String(auth)).toBe(401);
    }
    expect(seen.unsubscribes).toEqual([]);
  });

  it("does not answer a read method", async () => {
    const { seen, call } = makeApp();
    for (const method of ["PUT", "PATCH"]) {
      const response = await call(`/v1/contacts/${CTC}/unsubscribe`, { method });
      expect(response.status, method).toBeGreaterThanOrEqual(400);
    }
    expect(seen.unsubscribes).toEqual([]);
  });
});
