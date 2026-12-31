import type { AuthenticateResult, KeyCaller, PreviewTemplateResult } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The route POST /v1/templates/{id}/preview (D-137). Every other dependency is left out, so a route
// that calls one fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const TEMPLATE_ID = `tpl_${"a".repeat(24)}`;
const READER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_reader",
  scopes: ["templates:read"],
};
const WRITER_ONLY: KeyCaller = { ...READER, scopes: ["templates:write", "emails:send"] };
const PREVIEW = { id: TEMPLATE_ID, subject: "Hi Asha", text: "Hello Asha", html: null };

type Call = { caller: KeyCaller; input: { templateId: string; values?: Record<string, string> } };

function makeApp(
  options: { caller?: KeyCaller; result?: PreviewTemplateResult; maxRequestBytes?: number } = {},
) {
  const calls: Call[] = [];
  const deps = {
    maxRequestBytes: options.maxRequestBytes ?? 5000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? READER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    previewTemplate: async (
      caller: KeyCaller,
      input: Call["input"],
    ): Promise<PreviewTemplateResult> => {
      calls.push({ caller, input });
      return options.result ?? { ok: true, preview: PREVIEW };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const send = (
    path: string,
    body?: string,
    init: { method?: string; auth?: string | null; type?: string | null } = {},
  ) =>
    app.request(path, {
      method: init.method ?? "POST",
      headers: {
        ...(init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` }),
        ...(init.type === null ? {} : { "content-type": init.type ?? "application/json" }),
      },
      ...(body === undefined ? {} : { body }),
    });
  return { calls, send };
}

const URL_OK = `/v1/templates/${TEMPLATE_ID}/preview`;

describe("POST /v1/templates/{id}/preview", () => {
  it("answers 200 with the words, and gives core the caller, the ID and the values", async () => {
    const { calls, send } = makeApp();
    const res = await send(URL_OK, JSON.stringify({ values: { firstName: "Asha" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(PREVIEW);
    expect(calls).toEqual([
      { caller: READER, input: { templateId: TEMPLATE_ID, values: { firstName: "Asha" } } },
    ]);
  });

  it("takes an empty object, and then gives core no values", async () => {
    const { calls, send } = makeApp();
    expect((await send(URL_OK, "{}")).status).toBe(200);
    expect(calls[0]?.input).toEqual({ templateId: TEMPLATE_ID });
    expect(calls[0]?.input).not.toHaveProperty("values");
  });

  it("shows the HTML when the template has it", async () => {
    const { send } = makeApp({
      result: { ok: true, preview: { ...PREVIEW, html: "<p>Hello Asha</p>" } },
    });
    const body = (await (await send(URL_OK, "{}")).json()) as { html: string | null };
    expect(body.html).toBe("<p>Hello Asha</p>");
  });

  describe("who is calling", () => {
    it("answers 401 invalid_key with no key, and calls nothing", async () => {
      const { calls, send } = makeApp();
      const res = await send(URL_OK, "{}", { auth: null });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_key" } });
      expect(calls).toEqual([]);
    });

    it("answers 401 for a key we do not know", async () => {
      const { calls, send } = makeApp();
      const res = await send(URL_OK, "{}", { auth: `Bearer sk_${"B".repeat(43)}` });
      expect(res.status).toBe(401);
      expect(calls).toEqual([]);
    });

    it("answers 403 missing_scope for a key that cannot read templates, before the ID and the body", async () => {
      const { calls, send } = makeApp({ caller: WRITER_ONLY });
      for (const [path, body] of [
        [URL_OK, "{}"],
        ["/v1/templates/nonsense/preview", "{}"],
        [URL_OK, "not json"],
      ] as const) {
        const res = await send(path, body);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
          error: { code: "missing_scope", message: expect.stringContaining("templates:read") },
        });
      }
      expect(calls).toEqual([]);
    });
  });

  describe("the ID", () => {
    it.each([
      "nonsense",
      "tpl_short",
      `tpl_${"a".repeat(25)}`,
      `bct_${"a".repeat(24)}`,
      `TPL_${"a".repeat(24)}`,
      `tpl_${"a".repeat(23)}!`,
    ])("answers 404 template_not_found for %s, before the body is read", async (id) => {
      const { calls, send } = makeApp();
      const res = await send(`/v1/templates/${id}/preview`, "not json");
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({
        error: { code: "template_not_found", field: "id" },
      });
      expect(calls).toEqual([]);
    });
  });

  describe("the body", () => {
    it.each([
      ["no body", undefined],
      ["text that is not JSON", "hello"],
      ["a list", "[]"],
      ["null", "null"],
      ["a string", '"x"'],
    ])("answers 400 invalid_request for %s", async (_name, body) => {
      const { calls, send } = makeApp();
      const res = await send(URL_OK, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
      expect(calls).toEqual([]);
    });

    it.each([
      ["a field that we do not know", { name: "x" }, "name"],
      ["values that are a list", { values: ["a"] }, "values"],
      ["values that are a string", { values: "a" }, "values"],
      ["a value that is a number", { values: { age: 5 } }, "values.age"],
      ["a value that is null", { values: { age: null } }, "values.age"],
      ["a value that is an object", { values: { age: {} } }, "values.age"],
    ])("answers 400 invalid_request for %s, naming the field", async (_name, body, field) => {
      const { calls, send } = makeApp();
      const res = await send(URL_OK, JSON.stringify(body));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request", field } });
      expect(calls).toEqual([]);
    });

    it("answers 413 request_too_large for a body over the limit", async () => {
      const { calls, send } = makeApp({ maxRequestBytes: 100 });
      const res = await send(URL_OK, JSON.stringify({ values: { a: "x".repeat(500) } }));
      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject({ error: { code: "request_too_large" } });
      expect(calls).toEqual([]);
    });

    it("leaves the checks of the values to core, so a long value reaches it", async () => {
      const { calls, send } = makeApp();
      await send(URL_OK, JSON.stringify({ values: { name: "x".repeat(600) } }));
      expect(calls[0]?.input.values?.name).toHaveLength(600);
    });
  });

  describe("what core says", () => {
    it.each([
      [
        "template_not_found",
        404,
        { code: "template_not_found", message: "No template with this ID.", field: "id" },
      ],
      [
        "invalid_template_values",
        400,
        { code: "invalid_template_values", message: "A value is missing.", field: "values" },
      ],
    ] as const)("passes %s on with status %s", async (code, status, error) => {
      const { send } = makeApp({ result: { ok: false, error } });
      const res = await send(URL_OK, "{}");
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error });
      expect(error.code).toBe(code);
    });
  });

  describe("other methods", () => {
    it.each(["GET", "PUT", "PATCH", "DELETE"])(
      "answers 405 to %s with Allow: POST",
      async (method) => {
        const { calls, send } = makeApp();
        const res = await send(URL_OK, undefined, { method });
        expect(res.status).toBe(405);
        expect(res.headers.get("allow")).toBe("POST");
        expect(await res.json()).toMatchObject({ error: { code: "method_not_allowed" } });
        expect(calls).toEqual([]);
      },
    );
  });
});
