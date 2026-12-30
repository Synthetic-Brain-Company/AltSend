import type {
  AuthenticateResult,
  ChangeContactInput,
  ChangeContactResult,
  ImportContactsInput,
  ImportContactsResult,
  KeyCaller,
  UpsertContactInput,
  UpsertContactResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The details of a contact on the routes (D-124): PATCH /v1/contacts/{id}, and the three fields on
// the create and import routes. Every other dependency is left out, so a route that calls one fails
// the test.
const SECRET = `sk_${"A".repeat(43)}`;
const CONTACT_ID = `ctc_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_writer",
  scopes: ["contacts:write"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["contacts:read"] };
const CONTACT = {
  id: CONTACT_ID,
  email: "person@example.org",
  subscriptionStatus: "subscribed" as const,
  firstName: "Ada",
  lastName: null,
  attributes: { plan: "pro" },
  createdAt: new Date("2026-12-22T09:00:00.000Z"),
};
const CONTACT_JSON = { ...CONTACT, createdAt: "2026-12-22T09:00:00.000Z" };

function makeApp(
  options: {
    caller?: KeyCaller;
    change?: AppDeps["changeContactDetails"];
    maxRequestBytes?: number;
  } = {},
) {
  const changes: { caller: KeyCaller; input: ChangeContactInput }[] = [];
  const upserts: UpsertContactInput[] = [];
  const imports: ImportContactsInput[] = [];
  const deps = {
    maxRequestBytes: options.maxRequestBytes ?? 2000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    changeContactDetails:
      options.change ??
      (async (caller: KeyCaller, input: ChangeContactInput): Promise<ChangeContactResult> => {
        changes.push({ caller, input });
        return { ok: true, changed: true, contact: CONTACT };
      }),
    upsertContact: async (
      _caller: KeyCaller,
      input: UpsertContactInput,
    ): Promise<UpsertContactResult> => {
      upserts.push(input);
      return {
        ok: true,
        created: true,
        contact: {
          id: CONTACT_ID,
          email: "person@example.org",
          subscriptionStatus: "never_subscribed",
        },
      } as UpsertContactResult;
    },
    importContacts: async (
      _caller: KeyCaller,
      input: ImportContactsInput,
    ): Promise<ImportContactsResult> => {
      imports.push(input);
      return {
        ok: true,
        outcome: "imported",
        total: input.contacts.length,
        created: input.contacts.length,
        existing: 0,
        subscribed: 0,
        skippedSuppressed: 0,
        addedToList: 0,
      } as ImportContactsResult;
    },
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
    upserts,
    imports,
    send,
    patch: (id: string, body: string | undefined, auth?: string | null) =>
      send("PATCH", `/v1/contacts/${id}`, body, auth),
  };
}

describe("PATCH /v1/contacts/{id}", () => {
  it("passes the details to core and answers 200 with the contact and whether it changed", async () => {
    const { changes, patch } = makeApp();
    const response = await patch(
      CONTACT_ID,
      JSON.stringify({ firstName: "Ada", lastName: null, attributes: { plan: "pro", old: null } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...CONTACT_JSON, changed: true });
    expect(changes).toEqual([
      {
        caller: WRITER,
        input: {
          contactId: CONTACT_ID,
          firstName: "Ada",
          lastName: null,
          attributes: { plan: "pro", old: null },
        },
      },
    ]);
  });

  it("passes only the fields that were sent", async () => {
    const { changes, patch } = makeApp();
    await patch(CONTACT_ID, JSON.stringify({ lastName: "Lovelace" }));
    expect(changes[0]?.input).toEqual({ contactId: CONTACT_ID, lastName: "Lovelace" });
  });

  it("says changed false when core says so", async () => {
    const { patch } = makeApp({
      change: async () => ({ ok: true, changed: false, contact: CONTACT }),
    });
    const response = await patch(CONTACT_ID, JSON.stringify({ firstName: "Ada" }));
    expect(await response.json()).toMatchObject({ changed: false });
  });

  it("refuses a body with no field, a body that is not valid, and a field that is not known", async () => {
    const { changes, patch } = makeApp();
    const cases: [string | undefined, string][] = [
      [undefined, ""],
      ["not json", ""],
      ["[]", ""],
      ["{}", ""],
      [JSON.stringify({ extra: 1 }), "extra"],
      // A change of the details cannot change the address or the consent.
      [JSON.stringify({ firstName: "A", email: "other@example.org" }), "email"],
      [JSON.stringify({ firstName: "A", subscriptionStatus: "subscribed" }), "subscriptionStatus"],
      [JSON.stringify({ firstName: "A", subscribe: true }), "subscribe"],
      [JSON.stringify({ firstName: 5 }), "firstName"],
      [JSON.stringify({ lastName: ["a"] }), "lastName"],
      [JSON.stringify({ attributes: "plan=pro" }), "attributes"],
      [JSON.stringify({ attributes: [] }), "attributes"],
      [JSON.stringify({ attributes: { plan: 5 } }), "attributes.plan"],
      [JSON.stringify({ attributes: { plan: { a: 1 } } }), "attributes.plan"],
      [JSON.stringify({ attributes: null }), "attributes"],
    ];
    for (const [body, field] of cases) {
      const response = await patch(CONTACT_ID, body);
      expect(response.status, String(body)).toBe(400);
      const json = (await response.json()) as { error: { code: string; field?: string } };
      expect(json.error.code, String(body)).toBe("invalid_request");
      if (field !== "") expect(json.error.field, String(body)).toBe(field);
    }
    expect(changes).toEqual([]);
  });

  it("answers 413 for a body that is too big", async () => {
    const { changes, patch } = makeApp({ maxRequestBytes: 100 });
    const response = await patch(CONTACT_ID, JSON.stringify({ firstName: "x".repeat(400) }));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "request_too_large" } });
    expect(changes).toEqual([]);
  });

  it("answers 401 for no key and a wrong key, and does not call core", async () => {
    const { changes, patch } = makeApp();
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await patch(CONTACT_ID, JSON.stringify({ firstName: "A" }), auth);
      expect(response.status, String(auth)).toBe(401);
    }
    expect(changes).toEqual([]);
  });

  it("answers 403 for a key without contacts:write, before it looks at the ID or the body", async () => {
    const { changes, patch } = makeApp({ caller: READER });
    for (const [id, body] of [
      [CONTACT_ID, JSON.stringify({ firstName: "A" })],
      ["nope", JSON.stringify({ firstName: "A" })],
      [CONTACT_ID, "not json"],
    ] as const) {
      const response = await patch(id, body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    }
    expect(changes).toEqual([]);
  });

  it("answers 404 for an ID that cannot be ours, without a call to core", async () => {
    const { changes, patch } = makeApp();
    for (const id of ["nope", "ctc_short", `ctc_${"a".repeat(25)}`, `key_${"a".repeat(24)}`]) {
      const response = await patch(id, JSON.stringify({ firstName: "A" }));
      expect(response.status, id).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: "contact_not_found", field: "id" },
      });
    }
    expect(changes).toEqual([]);
  });

  it.each([
    ["contact_not_found", 404],
    ["invalid_name", 400],
    ["invalid_attributes", 400],
    ["key_limit_reached", 429],
  ] as const)("answers %s from core with %i, in the one error shape", async (code, status) => {
    const { patch } = makeApp({
      change: async () => ({ ok: false, error: { code, message: "Message.", field: "firstName" } }),
    });
    const response = await patch(CONTACT_ID, JSON.stringify({ firstName: "A" }));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      error: { code, message: "Message.", field: "firstName" },
    });
  });

  it("answers 500 without the text of an error that core threw", async () => {
    const { patch } = makeApp({
      change: async () => {
        throw new Error("database said no for person@example.org");
      },
    });
    const response = await patch(CONTACT_ID, JSON.stringify({ firstName: "A" }));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("person@example.org");
  });

  it("is not on this path for PUT and POST", async () => {
    const { changes, send } = makeApp();
    for (const method of ["PUT", "POST"]) {
      const response = await send(
        method,
        `/v1/contacts/${CONTACT_ID}`,
        JSON.stringify({ firstName: "A" }),
      );
      expect(response.status, method).toBe(404);
    }
    expect(changes).toEqual([]);
  });
});

describe("POST /v1/contacts with details", () => {
  it("passes the details to core, and only the ones that were sent", async () => {
    const { upserts, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/contacts",
      JSON.stringify({
        email: "person@example.org",
        firstName: "Ada",
        attributes: { plan: "pro" },
      }),
    );
    expect(response.status).toBe(201);
    expect(upserts).toEqual([
      { email: "person@example.org", firstName: "Ada", attributes: { plan: "pro" } },
    ]);
  });

  it("passes no detail when none was sent", async () => {
    const { upserts, send } = makeApp();
    await send("POST", "/v1/contacts", JSON.stringify({ email: "person@example.org" }));
    expect(upserts).toEqual([{ email: "person@example.org" }]);
  });

  it("refuses a detail of the wrong type, and calls core for nothing", async () => {
    const { upserts, send } = makeApp();
    for (const [extra, field] of [
      [{ firstName: 5 }, "firstName"],
      [{ attributes: { plan: 5 } }, "attributes.plan"],
      [{ attributes: ["a"] }, "attributes"],
    ] as const) {
      const response = await send(
        "POST",
        "/v1/contacts",
        JSON.stringify({ email: "person@example.org", ...extra }),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
    }
    expect(upserts).toEqual([]);
  });
});

describe("POST /v1/contacts/import with details", () => {
  it("passes the details of each row, and only the ones that were sent", async () => {
    const { imports, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/contacts/import",
      JSON.stringify({
        contacts: [
          { email: "a@example.org", firstName: "Ada", lastName: "Lovelace" },
          { email: "b@example.org", attributes: { plan: "pro" } },
          { email: "c@example.org" },
        ],
      }),
    );
    expect(response.status).toBe(200);
    expect(imports).toEqual([
      {
        contacts: [
          { email: "a@example.org", firstName: "Ada", lastName: "Lovelace" },
          { email: "b@example.org", attributes: { plan: "pro" } },
          { email: "c@example.org" },
        ],
      },
    ]);
  });

  it("refuses a row with a detail of the wrong type, and a field that is not known", async () => {
    const { imports, send } = makeApp();
    for (const row of [
      { email: "a@example.org", firstName: 5 },
      { email: "a@example.org", attributes: "plan" },
      { email: "a@example.org", phone: "1" },
    ]) {
      const response = await send(
        "POST",
        "/v1/contacts/import",
        JSON.stringify({ contacts: [row] }),
      );
      expect(response.status).toBe(400);
    }
    expect(imports).toEqual([]);
  });
});
