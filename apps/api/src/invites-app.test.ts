import type { InviteRead, PersonCaller, PersonRole } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp, type InviteDoorResult, type PersonAuthResult } from "./app.js";

// The invite routes (D-153). Every other dependency is left out, so a route that calls one fails
// the test. The rules about roles, owners, limits and tokens are in core and are tested there.
// Here the tests check what the routes do with the person, the ID, the body, the header and the
// answer.
const INVITE_ID = `inv_${"a".repeat(24)}`;
const TOKEN = "A".repeat(43);
const PERSON: PersonCaller = {
  kind: "person",
  accountId: "acc_example",
  userId: "usr_example",
  role: "admin" as PersonRole,
};
const USER = { id: "usr_example", name: "Asha Example", email: "asha@example.org" };
const NOT_SIGNED_IN: PersonAuthResult = {
  ok: false,
  error: { code: "not_signed_in", message: "Sign in to do this." },
};
const INVITE: InviteRead = {
  id: INVITE_ID,
  email: "ben@example.org",
  role: "developer",
  status: "pending",
  createdAt: new Date("2027-01-02T10:00:00.000Z"),
  expiresAt: new Date("2027-01-09T10:00:00.000Z"),
  acceptedAt: null,
};

function makeApp(
  options: {
    who?: PersonAuthResult;
    invited?: InviteDoorResult;
    revoked?: unknown;
    accepted?: unknown;
  } = {},
) {
  const calls: Array<{ name: string; caller: PersonCaller; input: unknown }> = [];
  const deps = {
    maxRequestBytes: 300,
    authenticate: async () => {
      throw new Error("A person route must not look for a key.");
    },
    authenticatePerson: async (): Promise<PersonAuthResult> =>
      options.who ?? { ok: true, person: PERSON, user: USER },
    inviteMember: async (caller: PersonCaller, input: unknown) => {
      calls.push({ name: "invite", caller, input });
      return options.invited ?? { ok: true, invite: INVITE, duplicate: false };
    },
    listInvites: async (caller: PersonCaller, input: unknown) => {
      calls.push({ name: "list", caller, input });
      return { ok: true, invites: [INVITE], nextCursor: null };
    },
    revokeInvite: async (caller: PersonCaller, input: unknown) => {
      calls.push({ name: "revoke", caller, input });
      return options.revoked ?? { ok: true, id: INVITE_ID, changed: true };
    },
    acceptInvite: async (caller: PersonCaller, input: unknown) => {
      calls.push({ name: "accept", caller, input });
      return (
        options.accepted ?? { ok: true, accountId: "acc_other", role: "developer", joined: true }
      );
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  return { calls, send };
}

describe("POST /v1/team/invites", () => {
  it("answers 201 with the invite and created true, and gives core the person and the body", async () => {
    const { calls, send } = makeApp();
    const res = await send("POST", "/v1/team/invites", {
      email: "ben@example.org",
      role: "developer",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: INVITE_ID,
      email: "ben@example.org",
      role: "developer",
      status: "pending",
      createdAt: "2027-01-02T10:00:00.000Z",
      expiresAt: "2027-01-09T10:00:00.000Z",
      acceptedAt: null,
      created: true,
    });
    expect(calls).toEqual([
      { name: "invite", caller: PERSON, input: { email: "ben@example.org", role: "developer" } },
    ]);
  });

  it("never puts a token or a link in the answer", async () => {
    const { send } = makeApp();
    const res = await send("POST", "/v1/team/invites", { email: "ben@example.org", role: "admin" });
    const text = await res.text();
    expect(text).not.toMatch(/token|link|http/i);
  });

  it("passes the Idempotency-Key on, and answers 200 with created false for a repeat", async () => {
    const { calls, send } = makeApp({ invited: { ok: true, invite: INVITE, duplicate: true } });
    const res = await send(
      "POST",
      "/v1/team/invites",
      { email: "ben@example.org", role: "developer" },
      { "idempotency-key": "key-1" },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { created: boolean }).created).toBe(false);
    expect(calls[0]?.input).toEqual({
      email: "ben@example.org",
      role: "developer",
      idempotencyKey: "key-1",
    });
  });

  it("refuses a bad Idempotency-Key, and does not call core", async () => {
    const { calls, send } = makeApp();
    for (const bad of ["has space", "a".repeat(256)]) {
      const res = await send(
        "POST",
        "/v1/team/invites",
        { email: "ben@example.org", role: "developer" },
        { "idempotency-key": bad },
      );
      expect(res.status, bad).toBe(400);
      const body = (await res.json()) as { error: { code: string; field: string } };
      expect(body.error).toMatchObject({ code: "invalid_request", field: "Idempotency-Key" });
    }
    expect(calls).toHaveLength(0);
  });

  it("refuses a body that is not right, and does not call core", async () => {
    const { calls, send } = makeApp();
    for (const body of [
      {},
      { email: "ben@example.org" },
      { role: "developer" },
      { email: 5, role: "developer" },
      { email: "ben@example.org", role: "developer", extra: true },
      "not json",
    ]) {
      const res = await send("POST", "/v1/team/invites", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it("answers the error of core with its own status and field", async () => {
    const table: Array<[string, number, string | undefined]> = [
      ["invalid_email", 400, "email"],
      ["invalid_role", 400, "role"],
      ["already_member", 409, "email"],
      ["too_many_invites", 429, undefined],
      ["missing_role", 403, undefined],
      ["recipient_suppressed", 422, "email"],
      ["server_misconfigured", 500, undefined],
    ];
    for (const [code, status, field] of table) {
      const { send } = makeApp({
        invited: {
          ok: false,
          error: { code, message: "Example.", ...(field ? { field } : {}) },
        } as InviteDoorResult,
      });
      const res = await send("POST", "/v1/team/invites", {
        email: "ben@example.org",
        role: "developer",
      });
      expect(res.status, code).toBe(status);
      const body = (await res.json()) as { error: { code: string; field?: string } };
      expect(body.error.code).toBe(code);
      expect(body.error.field).toBe(field);
    }
  });

  it("answers 401 for a person who is not signed in, and does not call core", async () => {
    const { calls, send } = makeApp({ who: NOT_SIGNED_IN });
    const res = await send("POST", "/v1/team/invites", {
      email: "ben@example.org",
      role: "developer",
    });
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe("GET /v1/team/invites", () => {
  it("lists with a page and passes the limit and the cursor", async () => {
    const { calls, send } = makeApp();
    const res = await send("GET", "/v1/team/invites?limit=5&cursor=abc");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: unknown[]; nextCursor: string | null };
    expect(body.data).toHaveLength(1);
    expect(body.nextCursor).toBeNull();
    expect(calls[0]).toMatchObject({ name: "list", input: { limit: 5, cursor: "abc" } });
  });

  it("refuses a limit that is not a number, and a query name it does not know", async () => {
    const { calls, send } = makeApp();
    expect((await send("GET", "/v1/team/invites?limit=abc")).status).toBe(400);
    expect((await send("GET", "/v1/team/invites?email=ben@example.org")).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("answers 401 for a person who is not signed in", async () => {
    const { calls, send } = makeApp({ who: NOT_SIGNED_IN });
    expect((await send("GET", "/v1/team/invites")).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe("DELETE /v1/team/invites/{id}", () => {
  it("ends the invite and says whether anything changed", async () => {
    const { calls, send } = makeApp();
    const res = await send("DELETE", `/v1/team/invites/${INVITE_ID}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: INVITE_ID, revoked: true, changed: true });
    expect(calls[0]).toMatchObject({ name: "revoke", input: { inviteId: INVITE_ID } });
  });

  it("answers 404 invite_not_found for a bad ID without asking core", async () => {
    const { calls, send } = makeApp();
    for (const id of ["nonsense", "inv_short", `mem_${"a".repeat(24)}`, `inv_${"a".repeat(25)}`]) {
      const res = await send("DELETE", `/v1/team/invites/${id}`);
      expect(res.status, id).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "invite_not_found",
      );
    }
    expect(calls).toHaveLength(0);
  });

  it("answers 409 for an invite that was used", async () => {
    const { send } = makeApp({
      revoked: { ok: false, error: { code: "invite_already_used", message: "Used." } },
    });
    expect((await send("DELETE", `/v1/team/invites/${INVITE_ID}`)).status).toBe(409);
  });

  it("answers 405 for another method, and 401 for a person who is not signed in", async () => {
    const { send } = makeApp();
    expect((await send("PATCH", `/v1/team/invites/${INVITE_ID}`, {})).status).toBe(405);
    const out = makeApp({ who: NOT_SIGNED_IN });
    expect((await out.send("DELETE", `/v1/team/invites/${INVITE_ID}`)).status).toBe(401);
    expect(out.calls).toHaveLength(0);
  });
});

describe("POST /v1/invites/accept", () => {
  it("gives core the token and answers with the account and the role", async () => {
    const { calls, send } = makeApp();
    const res = await send("POST", "/v1/invites/accept", { token: TOKEN });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accountId: "acc_other", role: "developer", joined: true });
    expect(calls[0]).toMatchObject({ name: "accept", caller: PERSON, input: { token: TOKEN } });
  });

  it("refuses a body with no token, a token that is not text, and more fields", async () => {
    const { calls, send } = makeApp();
    for (const body of [{}, { token: 5 }, { token: "" }, { token: TOKEN, extra: 1 }, "nope"]) {
      expect((await send("POST", "/v1/invites/accept", body)).status, JSON.stringify(body)).toBe(
        400,
      );
    }
    expect(calls).toHaveLength(0);
  });

  it("answers 404 invite_not_found with the same words for every token that does not work", async () => {
    const error = {
      code: "invite_not_found",
      message: "This invite does not work.",
      field: "token",
    };
    const { send } = makeApp({ accepted: { ok: false, error } });
    const res = await send("POST", "/v1/invites/accept", { token: TOKEN });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error });
  });

  it("answers 401 for a person who is not signed in, and 405 for a GET", async () => {
    const out = makeApp({ who: NOT_SIGNED_IN });
    expect((await out.send("POST", "/v1/invites/accept", { token: TOKEN })).status).toBe(401);
    expect(out.calls).toHaveLength(0);
    expect((await makeApp().send("GET", "/v1/invites/accept")).status).toBe(405);
  });
});
