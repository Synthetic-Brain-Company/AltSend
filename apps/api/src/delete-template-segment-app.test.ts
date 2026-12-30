import type {
  AuthenticateResult,
  DeleteSegmentResult,
  DeleteTemplateResult,
  KeyCaller,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The two delete routes, with every other dependency left out: a call to anything else fails the
// test (D-129).
const SECRET = `sk_${"A".repeat(43)}`;
const WRITER: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["templates:write", "segments:write"],
};
const READER: KeyCaller = { ...WRITER, scopes: ["templates:read", "segments:read"] };
const TEMPLATE = "tpl_abcdefghijklmnopqrstuvwx";
const SEGMENT = "seg_abcdefghijklmnopqrstuvwx";
const APPROVAL = "apr_abcdefghijklmnopqrstuvwx";

type Options = {
  caller?: KeyCaller;
  template?: DeleteTemplateResult;
  segment?: DeleteSegmentResult;
};

function makeApp(options: Options = {}) {
  const seen = { templates: [] as string[], segments: [] as string[] };
  const deps = {
    maxRequestBytes: 400,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: options.caller ?? WRITER }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    deleteTemplate: async (
      _who: KeyCaller,
      input: { templateId: string },
    ): Promise<DeleteTemplateResult> => {
      seen.templates.push(input.templateId);
      return options.template ?? { ok: true, outcome: "deleted", templateId: input.templateId };
    },
    deleteSegment: async (
      _who: KeyCaller,
      input: { segmentId: string },
    ): Promise<DeleteSegmentResult> => {
      seen.segments.push(input.segmentId);
      return options.segment ?? { ok: true, outcome: "deleted", segmentId: input.segmentId };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const call = (path: string, init: { method?: string; auth?: string | null } = {}) =>
    app.request(path, {
      method: init.method ?? "DELETE",
      headers: init.auth === null ? {} : { authorization: init.auth ?? `Bearer ${SECRET}` },
    });
  return { seen, call };
}

const CASES = [
  ["templates", "/v1/templates", TEMPLATE, "tpl_nope", "template_not_found"],
  ["segments", "/v1/segments", SEGMENT, "seg_nope", "segment_not_found"],
] as const;

describe.each(CASES)("DELETE /v1/%s/{id}", (name, base, id, _bad, _code) => {
  const seenOf = (seen: ReturnType<typeof makeApp>["seen"]) =>
    name === "templates" ? seen.templates : seen.segments;
  const waiting =
    name === "templates"
      ? ({
          ok: true,
          outcome: "approval_pending",
          templateId: id,
          approvalId: APPROVAL,
        } as const)
      : ({
          ok: true,
          outcome: "approval_pending",
          segmentId: id,
          approvalId: APPROVAL,
        } as const);
  it("answers 202 with the approval, and deletes nothing, when a person has not approved", async () => {
    const { call, seen } = makeApp(
      name === "templates"
        ? { template: waiting as DeleteTemplateResult }
        : { segment: waiting as DeleteSegmentResult },
    );
    const response = await call(`${base}/${id}`);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ id, approval: { id: APPROVAL, status: "pending" } });
    expect(seenOf(seen)).toEqual([id]);
  });

  it("answers 200 deleted true after a person approved", async () => {
    const { call } = makeApp();
    const response = await call(`${base}/${id}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id, deleted: true });
  });

  it("answers 401 without a good key, and does not call core", async () => {
    const { call, seen } = makeApp();
    expect((await call(`${base}/${id}`, { auth: null })).status).toBe(401);
    expect((await call(`${base}/${id}`, { auth: "Bearer nope" })).status).toBe(401);
    expect(seenOf(seen)).toEqual([]);
  });

  it("answers 403 without the write scope, and does not call core", async () => {
    const { call, seen } = makeApp({ caller: READER });
    const response = await call(`${base}/${id}`);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "missing_scope", message: expect.stringContaining(`${name}:write`) },
    });
    expect(seenOf(seen)).toEqual([]);
  });

  it("answers 404 for an ID that is not an ID, and does not call core", async () => {
    const { call, seen } = makeApp();
    expect((await call(`${base}/nope`)).status).toBe(404);
    expect((await call(`${base}/${id.slice(0, -1)}`)).status).toBe(404);
    expect(seenOf(seen)).toEqual([]);
  });

  it("passes an error of core on, with its status", async () => {
    const errors = [
      ["approval_required", 409],
      ["key_limit_reached", 429],
      [name === "templates" ? "template_not_found" : "segment_not_found", 404],
    ] as const;
    for (const [code, status] of errors) {
      const error = { code, message: "Example." };
      const { call } = makeApp(
        name === "templates"
          ? { template: { ok: false, error } }
          : { segment: { ok: false, error } },
      );
      const response = await call(`${base}/${id}`);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error });
    }
  });
});

describe("DELETE /v1/segments/{id} for a segment in use", () => {
  it("answers 409 segment_in_use", async () => {
    const error = { code: "segment_in_use" as const, message: "Example.", field: "id" };
    const { call } = makeApp({ segment: { ok: false, error } });
    const response = await call(`/v1/segments/${SEGMENT}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error });
  });
});
