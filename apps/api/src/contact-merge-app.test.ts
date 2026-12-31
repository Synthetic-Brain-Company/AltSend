import type { AuthenticateResult, KeyCaller, MergeContactsResult } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "./app.js";

// The route that merges one contact into another, with core faked (D-133). The deps that the
// route does not use are left out, so a call of any other dep would throw.
const SECRET = `sk_${"A".repeat(43)}`;
const ID = "ctc_abcdefghijklmnopqrstuvwx";
const INTO = "ctc_ABCDEFGHIJKLMNOPQRSTUVWX";
const APPROVAL = "apr_abcdefghijklmnopqrstuvwx";
const BOTH: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["contacts:write", "contacts:delete"],
};

type Seen = { caller: KeyCaller; input: { contactId: string; intoId: string } };

function makeApp(
  options: { caller?: KeyCaller; merge?: AppDeps["mergeContacts"]; maxRequestBytes?: number } = {},
) {
  const seen: Seen[] = [];
  const caller = options.caller ?? BOTH;
  const deps = {
    maxRequestBytes: options.maxRequestBytes ?? 600,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    mergeContacts:
      options.merge ??
      (async (who: KeyCaller, input: { contactId: string; intoId: string }) => {
        seen.push({ caller: who, input });
        return {
          ok: true,
          outcome: "merged",
          contactId: input.contactId,
          intoId: input.intoId,
          listsMoved: 2,
          detailsFilled: true,
        } satisfies MergeContactsResult;
      }),
  } as unknown as AppDeps;
  const app = createApp(deps);
  const post = (path: string, body: unknown, init: RequestInit = {}) =>
    app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...init,
    });
  return { app, post, seen };
}

describe("POST /v1/contacts/{id}/merge", () => {
  it("answers 200 and says what moved", async () => {
    const { post, seen } = makeApp();
    const response = await post(`/v1/contacts/${ID}/merge`, { into: INTO });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      id: ID,
      into: INTO,
      merged: true,
      listsMoved: 2,
      detailsFilled: true,
    });
    expect(seen).toEqual([{ caller: BOTH, input: { contactId: ID, intoId: INTO } }]);
  });

  it("answers 202 with the approval when a person has to approve, and says nothing is merged", async () => {
    const { post } = makeApp({
      merge: async () => ({
        ok: true,
        outcome: "approval_pending",
        contactId: ID,
        intoId: INTO,
        approvalId: APPROVAL,
      }),
    });
    const response = await post(`/v1/contacts/${ID}/merge`, { into: INTO });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      id: ID,
      into: INTO,
      approval: { id: APPROVAL, status: "pending" },
    });
  });

  it("answers the error that core gives, with its status", async () => {
    const cases = [
      ["contact_not_found", 404],
      ["invalid_merge", 400],
      ["invalid_attributes", 400],
      ["contact_has_history", 409],
      ["approval_required", 409],
      ["key_limit_reached", 429],
    ] as const;
    for (const [code, status] of cases) {
      const { post } = makeApp({
        merge: async () => ({
          ok: false,
          error: { code, message: "Example message.", field: "into" },
        }),
      });
      const response = await post(`/v1/contacts/${ID}/merge`, { into: INTO });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: { code, message: "Example message.", field: "into" },
      });
    }
  });

  it("needs a key", async () => {
    const { app, seen } = makeApp();
    const response = await app.request(`/v1/contacts/${ID}/merge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ into: INTO }),
    });
    expect(response.status).toBe(401);
    expect(seen).toEqual([]);
  });

  it("needs both scopes, and says which one is missing, before it reads the body", async () => {
    for (const [scopes, missing] of [
      [["contacts:write"], "contacts:delete"],
      [["contacts:delete"], "contacts:write"],
      [["contacts:read", "contacts:subscribe"], "contacts:write"],
    ] as const) {
      const { post, seen } = makeApp({ caller: { ...BOTH, scopes: [...scopes] } });
      const response = await post(`/v1/contacts/${ID}/merge`, "not json");
      expect(response.status).toBe(403);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("missing_scope");
      expect(body.error.message).toContain(missing);
      expect(seen).toEqual([]);
    }
  });

  it("answers contact_not_found for a bad ID in the path, and does not call core", async () => {
    const { post, seen } = makeApp();
    for (const id of [
      "nope",
      "ctc_short",
      "ctc_abcdefghijklmnopqrstuvwxyz",
      "apr_abcdefghijklmnopqrstuvwx",
    ]) {
      const response = await post(`/v1/contacts/${id}/merge`, { into: INTO });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: "contact_not_found", field: "id" },
      });
    }
    expect(seen).toEqual([]);
  });

  it("refuses a body that is not valid, and does not call core", async () => {
    const { post, seen } = makeApp();
    const bodies: unknown[] = [
      "not json",
      "",
      [],
      null,
      {},
      { into: 5 },
      { into: null },
      { into: INTO, extra: true },
      { Into: INTO },
    ];
    for (const body of bodies) {
      const response = await post(`/v1/contacts/${ID}/merge`, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(seen).toEqual([]);
  });

  it("refuses a body that is too big", async () => {
    const { post, seen } = makeApp({ maxRequestBytes: 40 });
    const response = await post(`/v1/contacts/${ID}/merge`, { into: `${INTO}${"x".repeat(100)}` });
    expect(response.status).toBe(413);
    expect(seen).toEqual([]);
  });

  it("passes an ID that is not a contact ID to core, which answers contact_not_found for into", async () => {
    const { post, seen } = makeApp();
    await post(`/v1/contacts/${ID}/merge`, { into: "nope" });
    expect(seen.map((one) => one.input)).toEqual([{ contactId: ID, intoId: "nope" }]);
  });

  it("answers 405 for another method, with Allow POST", async () => {
    const { app, seen } = makeApp();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const response = await app.request(`/v1/contacts/${ID}/merge`, {
        method,
        headers: { authorization: `Bearer ${SECRET}` },
      });
      expect(response.status, method).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
    expect(seen).toEqual([]);
  });
});
