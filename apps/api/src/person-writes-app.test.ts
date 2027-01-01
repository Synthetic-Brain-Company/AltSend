import type { AuthenticateResult, KeyCaller, PersonCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp, type PersonAuthResult } from "./app.js";
import { isPersonReadable, isPersonWritable } from "./person-reads.js";

// A signed-in person changes things with the cookie (D-146). Every other dependency is left out,
// so a route that calls one fails the test.
const SECRET = `sk_${"A".repeat(43)}`;
const PERSON: PersonCaller = {
  kind: "person",
  accountId: "acc_person",
  userId: "usr_person",
  role: "marketer",
};
const KEY: KeyCaller = {
  kind: "key",
  accountId: "acc_key",
  keyId: "key_example",
  scopes: ["lists:write"],
};
const HEADERS = {
  cookie: "a=b",
  origin: "https://app.example.test",
  "content-type": "application/json",
};

function makeApp(options: { role?: PersonCaller["role"]; who?: PersonAuthResult } = {}) {
  const lists: KeyCaller[] = [];
  const sends: KeyCaller[] = [];
  const reads: KeyCaller[] = [];
  const looked: Request[] = [];
  const deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: KEY }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    authenticatePerson: async (request: Request): Promise<PersonAuthResult> => {
      looked.push(request);
      return (
        options.who ?? {
          ok: true,
          person: { ...PERSON, role: options.role ?? PERSON.role },
          user: { id: "usr_person", name: "A", email: "a@example.org" },
        }
      );
    },
    createList: async (caller: KeyCaller, input: { name: string }) => {
      lists.push(caller);
      return {
        ok: true,
        created: true,
        list: {
          id: "lst_exampleexampleexample00",
          name: input.name,
          memberCount: 0,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      };
    },
    getAccount: async (caller: KeyCaller) => {
      reads.push(caller);
      return {
        ok: true,
        account: { id: caller.accountId, name: "Example", createdAt: new Date(0) },
      };
    },
    createKey: async (caller: KeyCaller) => {
      sends.push(caller);
      throw new Error("A role without the scope must not reach core.");
    },
  } as unknown as AppDeps;
  return { app: createApp(deps), lists, sends, reads, looked };
}

const post = (
  app: ReturnType<typeof makeApp>["app"],
  path: string,
  headers: Record<string, string> = HEADERS,
  body: unknown = { name: "Example" },
) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) });

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe("a signed-in person changes things with the cookie", () => {
  it("gives core the scopes of the role and marks the caller as a person", async () => {
    const m = makeApp({ role: "marketer" });
    const res = await post(m.app, "/v1/lists");
    expect(res.status).toBe(201);
    expect(m.lists).toHaveLength(1);
    const caller = m.lists[0];
    expect(caller?.accountId).toBe("acc_person");
    expect(caller?.keyId).toBe("usr_person");
    expect(caller?.actorType).toBe("person");
    expect(caller?.scopes).toContain("lists:write");
    expect(caller?.scopes).not.toContain("emails:send");
  });

  it("gives a read only the read scopes, and a change the read and write scopes", async () => {
    const m = makeApp({ role: "owner" });
    const read = await m.app.request("/v1/account", { headers: { cookie: "a=b" } });
    expect(read.status).toBe(200);
    const reader = m.reads[0];
    expect(reader?.scopes.length).toBeGreaterThan(0);
    for (const scope of reader?.scopes ?? []) expect(scope).toMatch(/:read$/);
    expect(reader).not.toHaveProperty("actorType");
    await post(m.app, "/v1/lists");
    const writer = m.lists[0];
    expect(writer?.scopes).toContain("lists:write");
    expect(writer?.scopes).toContain("lists:read");
  });

  it("answers 403 missing_scope for a role that lacks the scope, and never reaches core", async () => {
    // A marketer has no keys:write. The scope is checked before the body is read.
    const m = makeApp({ role: "marketer" });
    const res = await post(m.app, "/v1/keys", HEADERS, {});
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("missing_scope");
    expect(m.sends).toHaveLength(0);
  });

  it("follows the role: a developer may make a key and may not make a broadcast", async () => {
    const dev = makeApp({ role: "developer" });
    const made = await post(dev.app, "/v1/keys", HEADERS, {});
    // The scope passes, so the body is read next, and `{}` is not a valid key.
    expect(made.status).toBe(400);
    expect(await codeOf(made)).toBe("invalid_request");
    const broadcast = await post(dev.app, "/v1/broadcasts", HEADERS, {});
    expect(broadcast.status).toBe(403);
    expect(await codeOf(broadcast)).toBe("missing_scope");
  });

  it("looks at the whole request, so the Origin check is not skipped", async () => {
    const m = makeApp();
    await post(m.app, "/v1/lists");
    expect(m.looked).toHaveLength(1);
    expect(m.looked[0]?.method).toBe("POST");
    expect(m.looked[0]?.headers.get("origin")).toBe("https://app.example.test");
  });

  it("answers what the sign-in check answers: invalid_origin, and not_signed_in", async () => {
    const origin = makeApp({
      who: { ok: false, error: { code: "invalid_origin", message: "Use the dashboard." } },
    });
    const refused = await post(origin.app, "/v1/lists");
    expect(refused.status).toBe(403);
    expect(await codeOf(refused)).toBe("invalid_origin");
    expect(origin.lists).toHaveLength(0);
    const out = makeApp({
      who: { ok: false, error: { code: "not_signed_in", message: "Sign in to do this." } },
    });
    const none = await post(out.app, "/v1/lists");
    expect(none.status).toBe(401);
    expect(await codeOf(none)).toBe("not_signed_in");
    expect(out.lists).toHaveLength(0);
  });

  it("lets a key in the header win, and does not look at the cookie", async () => {
    const m = makeApp();
    const res = await post(m.app, "/v1/lists", { ...HEADERS, authorization: `Bearer ${SECRET}` });
    expect(res.status).toBe(201);
    expect(m.looked).toHaveLength(0);
    expect(m.lists[0]?.keyId).toBe("key_example");
    expect(m.lists[0]).not.toHaveProperty("actorType");
  });

  it("does not fall back to the cookie when the key is wrong", async () => {
    const m = makeApp();
    const res = await post(m.app, "/v1/lists", { ...HEADERS, authorization: "Bearer wrong" });
    expect(res.status).toBe(401);
    expect(await codeOf(res)).toBe("invalid_key");
    expect(m.looked).toHaveLength(0);
    expect(m.lists).toHaveLength(0);
  });

  it("does nothing with no cookie and no key", async () => {
    const m = makeApp();
    const { cookie: _cookie, ...bare } = HEADERS;
    const res = await post(m.app, "/v1/lists", bare);
    expect(res.status).toBe(401);
    expect(await codeOf(res)).toBe("invalid_key");
    expect(m.looked).toHaveLength(0);
  });

  it("does not let the cookie open a route that is only for a person, with a key's rules", async () => {
    // The approval routes read the person themselves. A role that cannot decide is refused in core,
    // so here the fake is missing and the route fails closed: it never answers 200.
    const m = makeApp({ role: "marketer" });
    const res = await post(m.app, "/v1/approvals/apr_exampleexampleexample00/approve", HEADERS, {});
    expect(res.status).not.toBe(200);
  });
});

describe("which calls a person may make", () => {
  it("allows every method that changes something, and no read", () => {
    for (const method of ["post", "POST", "put", "patch", "PATCH", "delete", "DELETE"]) {
      expect(isPersonWritable(method), method).toBe(true);
    }
    for (const method of ["get", "GET", "head", "HEAD", "options", "OPTIONS"]) {
      expect(isPersonWritable(method), method).toBe(false);
    }
  });

  it("never treats one call as both a read and a change", () => {
    for (const method of ["get", "post", "patch", "delete", "put", "head", "options"]) {
      expect(isPersonReadable(method, "/v1/emails") && isPersonWritable(method), method).toBe(
        false,
      );
    }
  });
});
