import type {
  AuthenticateResult,
  ChangeTemplateResult,
  CreateBroadcastDraftInput,
  CreateTemplateInput,
  CreateTemplateResult,
  GetTemplateResult,
  KeyCaller,
  ListTemplatesResult,
  SendAsInput,
  SendTransactionalResult,
  UpdateTemplateInput,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The template routes (D-125), and the template fields on the send and the broadcast draft. Every
// other dependency is left out, so a route that calls one fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const TEMPLATE_ID = `tpl_${"a".repeat(24)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_writer",
  scopes: ["templates:write", "emails:send", "broadcasts:write"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["templates:read"] };
const TEMPLATE = {
  id: TEMPLATE_ID,
  name: "Welcome",
  subject: "Hi {{firstName|friend}}",
  bodyText: "Hello {{firstName|friend}}",
  bodyHtml: null,
  createdAt: new Date("2026-12-22T09:00:00.000Z"),
  updatedAt: new Date("2026-12-22T09:00:00.000Z"),
};
const TEMPLATE_JSON = {
  ...TEMPLATE,
  createdAt: "2026-12-22T09:00:00.000Z",
  updatedAt: "2026-12-22T09:00:00.000Z",
};

function makeApp(options: { caller?: KeyCaller; maxRequestBytes?: number } = {}) {
  const creates: CreateTemplateInput[] = [];
  const updates: UpdateTemplateInput[] = [];
  const lists: { limit?: number; cursor?: string }[] = [];
  const gets: string[] = [];
  const sends: SendAsInput[] = [];
  const drafts: CreateBroadcastDraftInput[] = [];
  const deps = {
    maxRequestBytes: options.maxRequestBytes ?? 5000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    createTemplate: async (
      _caller: KeyCaller,
      input: CreateTemplateInput,
    ): Promise<CreateTemplateResult> => {
      creates.push(input);
      return { ok: true, created: input.idempotencyKey !== "again", template: TEMPLATE };
    },
    listTemplates: async (
      _caller: KeyCaller,
      input: { limit?: number; cursor?: string },
    ): Promise<ListTemplatesResult> => {
      lists.push(input);
      const { bodyText: _t, bodyHtml: _h, ...summary } = TEMPLATE;
      return { ok: true, templates: [summary], nextCursor: "next" };
    },
    getTemplate: async (
      _caller: KeyCaller,
      input: { templateId: string },
    ): Promise<GetTemplateResult> => {
      gets.push(input.templateId);
      return { ok: true, template: TEMPLATE };
    },
    previewTemplate: async () => {
      throw new Error("The route should not call previewTemplate.");
    },
    authenticatePerson: async () => {
      throw new Error("The route should not call authenticatePerson.");
    },
    approveApproval: async () => {
      throw new Error("The route should not call approveApproval.");
    },
    rejectApproval: async () => {
      throw new Error("The route should not call rejectApproval.");
    },
    liftPause: async () => {
      throw new Error("The route should not call liftPause.");
    },
    listTeamMembers: async () => {
      throw new Error("The route should not call listTeamMembers.");
    },
    changeMemberRole: async () => {
      throw new Error("The route should not call changeMemberRole.");
    },
    removeMember: async () => {
      throw new Error("The route should not call removeMember.");
    },
    inviteMember: async () => {
      throw new Error("The route should not call inviteMember.");
    },
    listInvites: async () => {
      throw new Error("The route should not call listInvites.");
    },
    revokeInvite: async () => {
      throw new Error("The route should not call revokeInvite.");
    },
    acceptInvite: async () => {
      throw new Error("The route should not call acceptInvite.");
    },
    listMyAccounts: async () => {
      throw new Error("The route should not call listMyAccounts.");
    },
    updateTemplate: async (
      _caller: KeyCaller,
      input: UpdateTemplateInput,
    ): Promise<ChangeTemplateResult> => {
      updates.push(input);
      return { ok: true, changed: true, template: TEMPLATE };
    },
    createSegment: async () => {
      throw new Error("The route should not call createSegment.");
    },
    listSegments: async () => {
      throw new Error("The route should not call listSegments.");
    },
    getSegment: async () => {
      throw new Error("The route should not call getSegment.");
    },
    updateSegment: async () => {
      throw new Error("The route should not call updateSegment.");
    },
    countSegment: async () => {
      throw new Error("The route should not call countSegment.");
    },
    enqueue: async () => {},
    send: async (_caller: KeyCaller, input: SendAsInput): Promise<SendTransactionalResult> => {
      sends.push(input);
      return { ok: true, messageId: "msg_example", contactId: "ctc_example", duplicate: false };
    },
    createBroadcast: async (_caller: KeyCaller, input: CreateBroadcastDraftInput) => {
      drafts.push(input);
      return { ok: true, created: true, broadcast: { id: "bct_example" } };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const send = (
    method: string,
    path: string,
    body?: string,
    headers: Record<string, string> = {},
    auth: string | null = `Bearer ${SECRET}`,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(auth === null ? {} : { authorization: auth }),
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  return { creates, updates, lists, gets, sends, drafts, send };
}

const GOOD = { name: "Welcome", subject: "Hi", bodyText: "Hello" };

describe("POST /v1/templates", () => {
  it("passes the fields and the Idempotency-Key to core, and answers 201 with the template", async () => {
    const { creates, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/templates",
      JSON.stringify({ ...GOOD, bodyHtml: "<p>x</p>" }),
      {
        "idempotency-key": "key-1",
      },
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ...TEMPLATE_JSON, created: true });
    expect(creates).toEqual([{ ...GOOD, bodyHtml: "<p>x</p>", idempotencyKey: "key-1" }]);
  });

  it("answers 200 when the key was used before", async () => {
    const { send } = makeApp();
    const response = await send("POST", "/v1/templates", JSON.stringify(GOOD), {
      "idempotency-key": "again",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ created: false });
  });

  it("passes no key and no HTML when none are sent", async () => {
    const { creates, send } = makeApp();
    await send("POST", "/v1/templates", JSON.stringify(GOOD));
    expect(creates).toEqual([GOOD]);
  });

  it.each([
    ["a missing name", { subject: "x", bodyText: "x" }, "name"],
    ["a missing subject", { name: "x", bodyText: "x" }, "subject"],
    ["a missing text", { name: "x", subject: "x" }, "bodyText"],
    ["a number for the name", { ...GOOD, name: 5 }, "name"],
    ["a field we do not know", { ...GOOD, accountId: "acc_other" }, "accountId"],
  ])("answers 400 for %s, and names the field", async (_label, body, field) => {
    const { creates, send } = makeApp();
    const response = await send("POST", "/v1/templates", JSON.stringify(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request", field } });
    expect(creates).toEqual([]);
  });

  it("answers 400 for a bad Idempotency-Key, 413 for a big body, and 401 without a key", async () => {
    const { creates, send } = makeApp({ maxRequestBytes: 100 });
    const bad = await send("POST", "/v1/templates", JSON.stringify(GOOD), {
      "idempotency-key": "has space",
    });
    expect(bad.status).toBe(400);
    const big = await send(
      "POST",
      "/v1/templates",
      JSON.stringify({ ...GOOD, bodyText: "x".repeat(500) }),
    );
    expect(big.status).toBe(413);
    const none = await send("POST", "/v1/templates", JSON.stringify(GOOD), {}, null);
    expect(none.status).toBe(401);
    expect(creates).toEqual([]);
  });

  it("answers 403 for a key without templates:write, before it reads the body", async () => {
    const { creates, send } = makeApp({ caller: READER });
    const response = await send("POST", "/v1/templates", "not json");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "missing_scope" } });
    expect(creates).toEqual([]);
  });
});

describe("GET /v1/templates", () => {
  it("answers a page with no body text, and passes limit and cursor", async () => {
    const { lists, send } = makeApp({ caller: READER });
    const response = await send("GET", "/v1/templates?limit=5&cursor=abc");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: object[]; nextCursor: string };
    expect(body.nextCursor).toBe("next");
    expect(Object.keys(body.data[0] ?? {}).sort()).toEqual([
      "createdAt",
      "id",
      "name",
      "subject",
      "updatedAt",
    ]);
    expect(lists).toEqual([{ limit: 5, cursor: "abc" }]);
  });

  it("answers 400 for a query we do not know, and 403 without templates:read", async () => {
    const reader = makeApp({ caller: READER });
    expect((await reader.send("GET", "/v1/templates?name=x")).status).toBe(400);
    expect((await reader.send("GET", "/v1/templates?limit=abc")).status).toBe(400);
    const writer = makeApp();
    expect((await writer.send("GET", "/v1/templates")).status).toBe(403);
    expect(writer.lists).toEqual([]);
  });
});

describe("GET /v1/templates/{id}", () => {
  it("answers the template with its words", async () => {
    const { gets, send } = makeApp({ caller: READER });
    const response = await send("GET", `/v1/templates/${TEMPLATE_ID}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(TEMPLATE_JSON);
    expect(gets).toEqual([TEMPLATE_ID]);
  });

  it("answers 404 for a bad ID without asking core, and 403 without templates:read", async () => {
    const reader = makeApp({ caller: READER });
    const response = await reader.send("GET", "/v1/templates/not-an-id");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "template_not_found", field: "id" },
    });
    expect(reader.gets).toEqual([]);
    const writer = makeApp();
    expect((await writer.send("GET", `/v1/templates/${TEMPLATE_ID}`)).status).toBe(403);
  });
});

describe("PATCH /v1/templates/{id}", () => {
  it("passes only the fields that were sent, and answers with changed", async () => {
    const { updates, send } = makeApp();
    const response = await send(
      "PATCH",
      `/v1/templates/${TEMPLATE_ID}`,
      JSON.stringify({ name: "New", bodyHtml: null }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...TEMPLATE_JSON, changed: true });
    expect(updates).toEqual([{ templateId: TEMPLATE_ID, name: "New", bodyHtml: null }]);
  });

  it.each([
    ["an empty body", {}],
    ["a field we do not know", { colour: "red" }],
    ["a number for the subject", { subject: 5 }],
  ])("answers 400 for %s", async (_label, body) => {
    const { updates, send } = makeApp();
    const response = await send("PATCH", `/v1/templates/${TEMPLATE_ID}`, JSON.stringify(body));
    expect(response.status).toBe(400);
    expect(updates).toEqual([]);
  });

  it("answers 404 for a bad ID, and 403 without templates:write", async () => {
    const writer = makeApp();
    expect(
      (await writer.send("PATCH", "/v1/templates/nope", JSON.stringify({ name: "x" }))).status,
    ).toBe(404);
    const reader = makeApp({ caller: READER });
    expect(
      (await reader.send("PATCH", `/v1/templates/${TEMPLATE_ID}`, JSON.stringify({ name: "x" })))
        .status,
    ).toBe(403);
    expect(writer.updates).toEqual([]);
    expect(reader.updates).toEqual([]);
  });

  // D-129: a template can be deleted after a person approved, so there is a DELETE route on one
  // template (tested in delete-template-segment-app.test.ts). The list takes no DELETE.
  it("answers 405 for other methods on the list, and has no PUT route on one template", async () => {
    const { send } = makeApp();
    expect((await send("PUT", `/v1/templates/${TEMPLATE_ID}`)).status).toBe(404);
    const other = await send("DELETE", "/v1/templates");
    expect(other.status).toBe(405);
    expect(other.headers.get("allow")).toBe("GET, POST");
  });
});

describe("a template on the send and the broadcast routes", () => {
  const MAIL = { from: "a@example.com", to: "b@example.org" };

  it("passes the templateId and the values to the send, with no subject", async () => {
    const { sends, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/emails",
      JSON.stringify({ ...MAIL, templateId: TEMPLATE_ID, values: { firstName: "Ann" } }),
    );
    expect(response.status).toBe(202);
    expect(sends[0]).toMatchObject({ templateId: TEMPLATE_ID, values: { firstName: "Ann" } });
    expect(sends[0]?.subject).toBeUndefined();
  });

  it("still needs a subject when there is no templateId", async () => {
    const { sends, send } = makeApp();
    const response = await send("POST", "/v1/emails", JSON.stringify({ ...MAIL, text: "x" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", field: "subject" },
    });
    expect(sends).toEqual([]);
  });

  it("refuses values that are not text", async () => {
    const { sends, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/emails",
      JSON.stringify({ ...MAIL, templateId: TEMPLATE_ID, values: { age: 5 } }),
    );
    expect(response.status).toBe(400);
    expect(sends).toEqual([]);
  });

  it("lets a broadcast draft come from a template, with no subject or text", async () => {
    const { drafts, send } = makeApp();
    const response = await send(
      "POST",
      "/v1/broadcasts",
      JSON.stringify({ name: "News", senderId: `snd_${"a".repeat(24)}`, templateId: TEMPLATE_ID }),
    );
    expect(response.status).toBe(201);
    expect(drafts).toEqual([
      { name: "News", senderId: `snd_${"a".repeat(24)}`, templateId: TEMPLATE_ID },
    ]);
  });
});
