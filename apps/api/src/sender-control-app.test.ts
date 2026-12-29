import type {
  AuthenticateResult,
  CreateSenderResult,
  DeleteSenderResult,
  KeyCaller,
  RenameSenderResult,
  SenderRead,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The three sender control routes, with every other dependency left out: a call to one of them
// fails the test (D-113).
const SECRET = `sk_${"A".repeat(43)}`;
const SND = `snd_${"a".repeat(24)}`;
const DOM = `dom_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["domains:write"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["domains:read"] };

const SENDER: SenderRead = {
  id: SND,
  domainId: DOM,
  fromEmail: "hello@mail.example.com",
  fromName: "Example Team",
  createdAt: new Date("2026-12-29T09:00:00.000Z"),
};
const SENDER_JSON = { ...SENDER, createdAt: "2026-12-29T09:00:00.000Z" };
const GOOD = { domainId: DOM, fromEmail: "hello@mail.example.com", fromName: "Example Team" };

type Seen = {
  creates: unknown[];
  renames: unknown[];
  deletes: unknown[];
};

function makeApp(
  options: {
    caller?: KeyCaller;
    createSender?: AppDeps["createSender"];
    renameSender?: AppDeps["renameSender"];
    deleteSender?: AppDeps["deleteSender"];
  } = {},
) {
  const seen: Seen = { creates: [], renames: [], deletes: [] };
  const deps = {
    maxRequestBytes: 300,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    createSender:
      options.createSender ??
      (async (_caller, input): Promise<CreateSenderResult> => {
        seen.creates.push(input);
        return { ok: true, created: true, sender: SENDER };
      }),
    renameSender:
      options.renameSender ??
      (async (_caller, input): Promise<RenameSenderResult> => {
        seen.renames.push(input);
        return { ok: true, changed: true, sender: SENDER };
      }),
    deleteSender:
      options.deleteSender ??
      (async (_caller, input): Promise<DeleteSenderResult> => {
        seen.deletes.push(input);
        return { ok: true, outcome: "deleted", senderId: input.senderId };
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, init: { method: string; auth?: string | null; body?: string }) =>
    app.request(path, {
      method: init.method,
      headers: {
        ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
        "content-type": "application/json",
      },
      ...(init.body === undefined ? {} : { body: init.body }),
    });
  return { seen, call };
}

describe("POST /v1/senders", () => {
  it("passes the body to core and answers 201 with the sender and created: true", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/senders", { method: "POST", body: JSON.stringify(GOOD) });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ...SENDER_JSON, created: true });
    expect(seen.creates).toEqual([GOOD]);
  });

  it("answers 200 when the same sender was there already", async () => {
    const { call } = makeApp({
      createSender: async () => ({ ok: true, created: false, sender: SENDER }),
    });
    const response = await call("/v1/senders", { method: "POST", body: JSON.stringify(GOOD) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...SENDER_JSON, created: false });
  });

  it.each([
    ["missing_scope", 403],
    ["invalid_email", 400],
    ["invalid_from_name", 400],
    ["sender_domain_not_found", 404],
    ["sender_domain_not_allowed", 403],
    ["sender_not_on_domain", 422],
    ["sender_exists", 409],
    ["key_limit_reached", 429],
  ] as const)("answers %s from core with %i, in the one error shape", async (code, status) => {
    const { call } = makeApp({
      createSender: async () => ({ ok: false, error: { code, message: "Message.", field: "x" } }),
    });
    const response = await call("/v1/senders", { method: "POST", body: JSON.stringify(GOOD) });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Message.", field: "x" } });
  });

  it("answers 401 without a key, and 403 for a key without the scope, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call("/v1/senders", {
        method: "POST",
        auth,
        body: JSON.stringify(GOOD),
      });
      expect(response.status, String(auth)).toBe(401);
    }
    const reader = makeApp({ caller: READER });
    const denied = await reader.call("/v1/senders", { method: "POST", body: JSON.stringify(GOOD) });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "missing_scope" } });
    expect(seen.creates).toEqual([]);
    expect(reader.seen.creates).toEqual([]);
  });

  it.each([
    ["no body", undefined],
    ["not JSON", "{"],
    ["an array", "[]"],
    ["no domain", JSON.stringify({ fromEmail: "a@b.co", fromName: "X" })],
    ["no address", JSON.stringify({ domainId: DOM, fromName: "X" })],
    ["no name", JSON.stringify({ domainId: DOM, fromEmail: "a@b.co" })],
    ["a field that is not text", JSON.stringify({ ...GOOD, fromName: 5 })],
    ["an extra field", JSON.stringify({ ...GOOD, accountId: "acc_other" })],
  ])("refuses %s and does not call core", async (_name, body) => {
    const { seen, call } = makeApp();
    const response = await call("/v1/senders", {
      method: "POST",
      ...(body === undefined ? {} : { body }),
    });
    expect(response.status).toBe(400);
    expect(seen.creates).toEqual([]);
  });

  it("refuses a body that is too big", async () => {
    const { seen, call } = makeApp();
    const response = await call("/v1/senders", {
      method: "POST",
      body: JSON.stringify({ ...GOOD, fromName: "a".repeat(400) }),
    });
    expect(response.status).toBe(413);
    expect(seen.creates).toEqual([]);
  });

  it("says that GET and POST are allowed on the path", async () => {
    const { call } = makeApp();
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const response = await call("/v1/senders", { method });
      expect(response.status, method).toBe(405);
      expect(response.headers.get("allow"), method).toBe("GET, POST");
    }
  });
});

describe("PATCH /v1/senders/{id}", () => {
  const body = JSON.stringify({ fromName: "New Name" });

  it("passes the ID and the name to core and answers 200 with the sender and changed", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/senders/${SND}`, { method: "PATCH", body });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...SENDER_JSON, changed: true });
    expect(seen.renames).toEqual([{ senderId: SND, fromName: "New Name" }]);
  });

  it.each([
    ["sender_not_found", 404],
    ["sender_in_use", 409],
    ["invalid_from_name", 400],
    ["missing_scope", 403],
    ["key_limit_reached", 429],
  ] as const)("answers %s from core with %i", async (code, status) => {
    const { call } = makeApp({
      renameSender: async () => ({ ok: false, error: { code, message: "Message." } }),
    });
    const response = await call(`/v1/senders/${SND}`, { method: "PATCH", body });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: "Message." } });
  });

  it("answers 404 for an ID that cannot be ours, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const id of ["nope", "snd_short", `snd_${"a".repeat(25)}`, `dom_${"a".repeat(24)}`]) {
      const response = await call(`/v1/senders/${id}`, { method: "PATCH", body });
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: "sender_not_found", field: "id" },
      });
    }
    expect(seen.renames).toEqual([]);
  });

  it("answers 401 and 403 before it reads the body, and does not call core", async () => {
    const { seen, call } = makeApp();
    expect((await call(`/v1/senders/${SND}`, { method: "PATCH", auth: null, body })).status).toBe(
      401,
    );
    const reader = makeApp({ caller: READER });
    expect((await reader.call(`/v1/senders/${SND}`, { method: "PATCH", body })).status).toBe(403);
    expect(seen.renames).toEqual([]);
    expect(reader.seen.renames).toEqual([]);
  });

  it.each([
    ["no body", undefined],
    ["no name", "{}"],
    ["a name that is not text", JSON.stringify({ fromName: 5 })],
    ["an extra field", JSON.stringify({ fromName: "X", fromEmail: "a@b.co" })],
  ])("refuses %s and does not call core", async (_name, bad) => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/senders/${SND}`, {
      method: "PATCH",
      ...(bad === undefined ? {} : { body: bad }),
    });
    expect(response.status).toBe(400);
    expect(seen.renames).toEqual([]);
  });
});

describe("DELETE /v1/senders/{id}", () => {
  it("answers 200 when the sender is removed", async () => {
    const { seen, call } = makeApp();
    const response = await call(`/v1/senders/${SND}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: SND, deleted: true });
    expect(seen.deletes).toEqual([{ senderId: SND }]);
  });

  it("answers 202 with the approval ID when a person has to decide first", async () => {
    const { call } = makeApp({
      deleteSender: async (_caller, input) => ({
        ok: true,
        outcome: "approval_pending",
        senderId: input.senderId,
        approvalId: "apr_example",
      }),
    });
    const response = await call(`/v1/senders/${SND}`, { method: "DELETE" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      id: SND,
      approval: { id: "apr_example", status: "pending" },
    });
  });

  it.each([
    ["sender_not_found", 404],
    ["sender_in_use", 409],
    ["approval_required", 409],
    ["missing_scope", 403],
    ["key_limit_reached", 429],
  ] as const)("answers %s from core with %i", async (code, status) => {
    const { call } = makeApp({
      deleteSender: async () => ({ ok: false, error: { code, message: "Message." } }),
    });
    const response = await call(`/v1/senders/${SND}`, { method: "DELETE" });
    expect(response.status).toBe(status);
  });

  it("answers 404 for an ID that cannot be ours, 401 without a key and 403 without the scope", async () => {
    const { seen, call } = makeApp();
    expect((await call("/v1/senders/nope", { method: "DELETE" })).status).toBe(404);
    expect((await call(`/v1/senders/${SND}`, { method: "DELETE", auth: null })).status).toBe(401);
    const reader = makeApp({ caller: READER });
    expect((await reader.call(`/v1/senders/${SND}`, { method: "DELETE" })).status).toBe(403);
    expect(seen.deletes).toEqual([]);
    expect(reader.seen.deletes).toEqual([]);
  });
});
