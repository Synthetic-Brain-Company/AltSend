import type {
  ChangeMemberRoleResult,
  ListTeamMembersInput,
  ListTeamMembersResult,
  MemberRead,
  PersonCaller,
  PersonRole,
  RemoveMemberResult,
} from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp, type PersonAuthResult } from "./app.js";

// The team routes (D-149). Every other dependency is left out, so a route that calls one fails the
// test. The role rules and the rules about owners are in core and are tested there. Here the tests
// check what the routes do with the person, the ID, the body, the query and the answer.
const MEMBER_ID = `mem_${"a".repeat(24)}`;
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
const MEMBER: MemberRead = {
  id: MEMBER_ID,
  accountId: "acc_example",
  userId: "usr_other",
  name: "Ben Example",
  email: "ben@example.org",
  role: "developer",
  joinedAt: new Date("2026-12-01T08:00:00.000Z"),
};

function makeApp(
  options: {
    who?: PersonAuthResult;
    listed?: ListTeamMembersResult;
    changed?: ChangeMemberRoleResult;
    removed?: RemoveMemberResult;
  } = {},
) {
  const list: Array<{ caller: PersonCaller; input: ListTeamMembersInput }> = [];
  const change: Array<{ caller: PersonCaller; input: { memberId: string; role: string } }> = [];
  const remove: Array<{ caller: PersonCaller; input: { memberId: string } }> = [];
  const requests: Request[] = [];
  const deps = {
    maxRequestBytes: 200,
    authenticate: async () => {
      throw new Error("A person route must not look for a key.");
    },
    authenticatePerson: async (request: Request): Promise<PersonAuthResult> => {
      requests.push(request);
      return options.who ?? { ok: true, person: PERSON, user: USER };
    },
    listTeamMembers: async (caller: PersonCaller, input: ListTeamMembersInput) => {
      list.push({ caller, input });
      return options.listed ?? { ok: true, members: [MEMBER], nextCursor: null };
    },
    changeMemberRole: async (caller: PersonCaller, input: { memberId: string; role: string }) => {
      change.push({ caller, input });
      return options.changed ?? { ok: true, id: input.memberId, role: "marketer", changed: true };
    },
    removeMember: async (caller: PersonCaller, input: { memberId: string }) => {
      remove.push({ caller, input });
      return options.removed ?? { ok: true, id: input.memberId };
    },
  } as unknown as AppDeps;
  const app = createApp(deps);
  const send = (
    method: string,
    path: string,
    body?: string,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        origin: "https://app.example.test",
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    });
  return { list, change, remove, requests, app, send };
}

const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; field?: string; message: string } }).error;

describe("GET /v1/team/members", () => {
  it("answers 200 with the page, and gives core the person and the paging", async () => {
    const m = makeApp({
      listed: { ok: true, members: [MEMBER], nextCursor: "abc" },
    });
    const res = await m.send("GET", "/v1/team/members?limit=5&cursor=xyz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [{ ...MEMBER, joinedAt: "2026-12-01T08:00:00.000Z" }],
      nextCursor: "abc",
    });
    expect(m.list).toEqual([{ caller: PERSON, input: { limit: 5, cursor: "xyz" } }]);
  });

  it("sends no paging that the caller did not give", async () => {
    const m = makeApp();
    await m.send("GET", "/v1/team/members");
    expect(m.list[0]?.input).toEqual({});
  });

  it("gives the whole request to the person check, so it sees the cookie", async () => {
    const m = makeApp();
    await m.send("GET", "/v1/team/members", undefined, { cookie: "a=b" });
    expect(m.requests[0]?.headers.get("cookie")).toBe("a=b");
    expect(m.requests[0]?.method).toBe("GET");
  });

  it("asks who is calling first, and reads nothing when nobody is signed in", async () => {
    for (const who of [
      NOT_SIGNED_IN,
      { ok: false, error: { code: "invalid_origin", message: "From the dashboard only." } },
    ] as PersonAuthResult[]) {
      const m = makeApp({ who });
      const res = await m.send("GET", "/v1/team/members?nonsense=1");
      expect(res.status).toBe(who.ok ? 200 : who.error.code === "invalid_origin" ? 403 : 401);
      expect(m.list).toHaveLength(0);
    }
  });

  it("answers 400 invalid_request for a query that it does not know or cannot read", async () => {
    for (const query of ["?nonsense=1", "?limit=abc", "?limit=-1", `?cursor=${"a".repeat(201)}`]) {
      const m = makeApp();
      const res = await m.send("GET", `/v1/team/members${query}`);
      expect(res.status, query).toBe(400);
      expect((await errorOf(res)).code).toBe("invalid_request");
      expect(m.list).toHaveLength(0);
    }
  });

  it.each([
    ["missing_role", 403],
    ["invalid_limit", 400],
    ["invalid_cursor", 400],
  ] as const)("shows the error %s of core as %i", async (code, status) => {
    const m = makeApp({ listed: { ok: false, error: { code, message: "Example." } } });
    const res = await m.send("GET", "/v1/team/members");
    expect(res.status).toBe(status);
    expect((await errorOf(res)).code).toBe(code);
  });
});

describe("POST /v1/team/members/{id}/role", () => {
  const path = `/v1/team/members/${MEMBER_ID}/role`;

  it("answers 200 and gives core the person, the ID and the role", async () => {
    const m = makeApp({ changed: { ok: true, id: MEMBER_ID, role: "admin", changed: true } });
    const res = await m.send("POST", path, JSON.stringify({ role: "admin" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: MEMBER_ID, role: "admin", changed: true });
    expect(m.change).toEqual([{ caller: PERSON, input: { memberId: MEMBER_ID, role: "admin" } }]);
  });

  it("says changed false when core says so", async () => {
    const m = makeApp({ changed: { ok: true, id: MEMBER_ID, role: "admin", changed: false } });
    const res = await m.send("POST", path, JSON.stringify({ role: "admin" }));
    expect(await res.json()).toEqual({ id: MEMBER_ID, role: "admin", changed: false });
  });

  it("gives the whole request to the person check, so it sees the cookie and the origin", async () => {
    const m = makeApp();
    await m.send("POST", path, JSON.stringify({ role: "admin" }), { cookie: "a=b" });
    expect(m.requests[0]?.headers.get("cookie")).toBe("a=b");
    expect(m.requests[0]?.headers.get("origin")).toBe("https://app.example.test");
    expect(m.requests[0]?.method).toBe("POST");
  });

  it("asks who is calling first, and reads nothing when nobody is signed in", async () => {
    for (const who of [
      NOT_SIGNED_IN,
      { ok: false, error: { code: "invalid_origin", message: "From the dashboard only." } },
    ] as PersonAuthResult[]) {
      const m = makeApp({ who });
      const res = await m.send("POST", path, "not json");
      expect(res.status).toBe(who.ok ? 200 : who.error.code === "invalid_origin" ? 403 : 401);
      expect(m.change).toHaveLength(0);
    }
  });

  it("answers 404 member_not_found for an ID that cannot be ours, before it reads the body", async () => {
    const m = makeApp();
    for (const id of [
      "nonsense",
      `mem_${"a".repeat(23)}`,
      `mem_${"a".repeat(25)}`,
      `usr_${"a".repeat(24)}`,
    ]) {
      const res = await m.send("POST", `/v1/team/members/${id}/role`, "not json");
      expect(res.status, id).toBe(404);
      expect(await errorOf(res)).toMatchObject({ code: "member_not_found", field: "id" });
    }
    expect(m.change).toHaveLength(0);
  });

  it("answers 400 for a body that is not JSON, has no role, has another field, or is too big", async () => {
    const bodies = [
      "not json",
      "{}",
      "[]",
      JSON.stringify({ role: 5 }),
      JSON.stringify({ role: "" }),
      JSON.stringify({ role: "admin", extra: true }),
      JSON.stringify({ role: "a".repeat(41) }),
    ];
    for (const body of bodies) {
      const m = makeApp();
      const res = await m.send("POST", path, body);
      expect(res.status, body).toBe(400);
      expect(m.change).toHaveLength(0);
    }
    const big = makeApp();
    const res = await big.send("POST", path, JSON.stringify({ role: "x".repeat(300) }));
    expect(res.status).toBe(413);
    expect(big.change).toHaveLength(0);
  });

  it.each([
    ["missing_role", 403],
    ["member_not_found", 404],
    ["invalid_role", 400],
    ["last_owner", 409],
  ] as const)("shows the error %s of core as %i", async (code, status) => {
    const m = makeApp({
      changed: { ok: false, error: { code, message: "Example.", field: "role" } },
    });
    const res = await m.send("POST", path, JSON.stringify({ role: "admin" }));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toMatchObject({ code, field: "role" });
  });

  it("answers 405 with the Allow header for other methods", async () => {
    const m = makeApp();
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const res = await m.send(method, path);
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    expect(m.change).toHaveLength(0);
  });
});

describe("DELETE /v1/team/members/{id}", () => {
  const path = `/v1/team/members/${MEMBER_ID}`;

  it("answers 200 and gives core the person and the ID", async () => {
    const m = makeApp();
    const res = await m.send("DELETE", path);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: MEMBER_ID, removed: true });
    expect(m.remove).toEqual([{ caller: PERSON, input: { memberId: MEMBER_ID } }]);
  });

  it("asks who is calling first, and removes nobody when nobody is signed in", async () => {
    for (const who of [
      NOT_SIGNED_IN,
      { ok: false, error: { code: "invalid_origin", message: "From the dashboard only." } },
    ] as PersonAuthResult[]) {
      const m = makeApp({ who });
      const res = await m.send("DELETE", path);
      expect(res.status).toBe(who.ok ? 200 : who.error.code === "invalid_origin" ? 403 : 401);
      expect(m.remove).toHaveLength(0);
    }
  });

  it("gives the whole request to the person check, so it sees the cookie and the method", async () => {
    const m = makeApp();
    await m.send("DELETE", path, undefined, { cookie: "a=b" });
    expect(m.requests[0]?.headers.get("cookie")).toBe("a=b");
    expect(m.requests[0]?.method).toBe("DELETE");
  });

  it("answers 404 member_not_found for an ID that cannot be ours, and removes nobody", async () => {
    const m = makeApp();
    for (const id of ["nonsense", `mem_${"a".repeat(23)}`, `usr_${"a".repeat(24)}`]) {
      const res = await m.send("DELETE", `/v1/team/members/${id}`);
      expect(res.status, id).toBe(404);
      expect(await errorOf(res)).toMatchObject({ code: "member_not_found", field: "id" });
    }
    expect(m.remove).toHaveLength(0);
  });

  it.each([
    ["missing_role", 403],
    ["member_not_found", 404],
    ["last_owner", 409],
  ] as const)("shows the error %s of core as %i", async (code, status) => {
    const m = makeApp({ removed: { ok: false, error: { code, message: "Example." } } });
    const res = await m.send("DELETE", path);
    expect(res.status).toBe(status);
    expect((await errorOf(res)).code).toBe(code);
  });

  it("answers 405 with the Allow header for other methods", async () => {
    const m = makeApp();
    for (const method of ["GET", "POST", "PUT", "PATCH"]) {
      const res = await m.send(method, path);
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("DELETE");
    }
    expect(m.remove).toHaveLength(0);
  });
});

describe("/v1/team/members", () => {
  it("answers 405 with the Allow header for other methods", async () => {
    const m = makeApp();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await m.send(method, "/v1/team/members");
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("GET");
    }
    expect(m.list).toHaveLength(0);
  });
});
