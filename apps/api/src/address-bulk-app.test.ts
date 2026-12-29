import type { AuthenticateResult, BulkAddressResult, KeyCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The two bulk routes, with every other dependency left out: a call to one of them fails the test
// (D-111).
const SECRET = `sk_${"A".repeat(43)}`;
const CTC = `ctc_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["contacts:write"],
};

type Seen = {
  blocks: { caller: KeyCaller; input: { emails: string[] } }[];
  unsubscribes: { caller: KeyCaller; input: { contactIds: string[] } }[];
};

function makeApp(
  options: {
    blockAddresses?: AppDeps["blockAddresses"];
    unsubscribeContacts?: AppDeps["unsubscribeContacts"];
  } = {},
) {
  const seen: Seen = { blocks: [], unsubscribes: [] };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    blockAddresses:
      options.blockAddresses ??
      (async (caller, input): Promise<BulkAddressResult> => {
        seen.blocks.push({ caller, input });
        return { ok: true, total: 2, created: 1, alreadyBlocked: 1 };
      }),
    unsubscribeContacts:
      options.unsubscribeContacts ??
      (async (caller, input): Promise<BulkAddressResult> => {
        seen.unsubscribes.push({ caller, input });
        return { ok: true, total: 3, created: 3, alreadyBlocked: 0 };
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

const ROUTES = [
  {
    name: "POST /v1/suppressions/import",
    path: "/v1/suppressions/import",
    field: "emails",
    good: { emails: ["a@example.org", "b@example.org"] },
    key: "blocks" as const,
    fake: "blockAddresses" as const,
    answer: { total: 2, created: 1, alreadyBlocked: 1 },
  },
  {
    name: "POST /v1/contacts/unsubscribe",
    path: "/v1/contacts/unsubscribe",
    field: "contactIds",
    good: { contactIds: [CTC, CTC] },
    key: "unsubscribes" as const,
    fake: "unsubscribeContacts" as const,
    answer: { total: 3, created: 3, alreadyBlocked: 0 },
  },
];

describe.each(ROUTES)("$name", ({ path, field, good, key, fake, answer }) => {
  it("passes the list to core and answers 200 with the counts", async () => {
    const { seen, call } = makeApp();
    const response = await call(path, { body: JSON.stringify(good) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(answer);
    expect(seen[key]).toEqual([{ caller: WRITER, input: good }]);
  });

  it("answers the error of core with its status, in the one error shape", async () => {
    const errors = [
      { code: "missing_scope", status: 403 },
      { code: "invalid_import", status: 400 },
      { code: "invalid_email", status: 400 },
      { code: "contact_not_found", status: 404 },
      { code: "key_limit_reached", status: 429 },
    ] as const;
    for (const { code, status } of errors) {
      const { call } = makeApp({
        [fake]: async () => ({ ok: false, error: { code, message: "Message.", field } }),
      });
      const response = await call(path, { body: JSON.stringify(good) });
      expect(response.status, code).toBe(status);
      expect(await response.json()).toEqual({ error: { code, message: "Message.", field } });
    }
  });

  it("answers 401 without a key, and does not call core", async () => {
    const { seen, call } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call(path, { auth, body: JSON.stringify(good) });
      expect(response.status, String(auth)).toBe(401);
    }
    expect(seen[key]).toEqual([]);
  });

  it.each([
    ["no body", undefined],
    ["not JSON", "{"],
    ["an array", "[]"],
    ["an empty object", "{}"],
    ["a list that is not a list", JSON.stringify({ emails: "a@example.org", contactIds: CTC })],
    ["items that are not text", JSON.stringify({ emails: [1], contactIds: [1] })],
    ["an extra field", JSON.stringify({ ...good, subscribe: true })],
  ])("refuses %s and does not call core", async (_name, body) => {
    const { seen, call } = makeApp();
    const response = await call(path, body === undefined ? {} : { body });
    expect(response.status).toBe(400);
    expect(seen[key]).toEqual([]);
  });

  it("refuses a body that is too big", async () => {
    const { seen, call } = makeApp();
    const big = { [field]: Array.from({ length: 40 }, () => `${"a".repeat(30)}@example.org`) };
    const response = await call(path, { body: JSON.stringify(big) });
    expect(response.status).toBe(413);
    expect(seen[key]).toEqual([]);
  });

  it("does not answer a read method", async () => {
    const { seen, call } = makeApp();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await call(path, { method });
      expect(response.status, method).toBeGreaterThanOrEqual(400);
    }
    expect(seen[key]).toEqual([]);
  });
});
