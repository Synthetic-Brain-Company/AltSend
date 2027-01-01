import type { AuthenticateResult, KeyCaller, PersonCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp, type PersonAuthResult } from "./app.js";
import { isPersonReadable, PERSON_READ_EXCLUDED } from "./person-reads.js";

// A signed-in person reads with the cookie (D-141). Every other dependency is left out, so a route
// that calls one fails the test.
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
  scopes: ["account:read", "emails:read", "keys:read"],
};

function makeApp(who?: PersonAuthResult) {
  const accountReads: KeyCaller[] = [];
  const keyListReads: KeyCaller[] = [];
  const people: Request[] = [];
  const deps = {
    maxRequestBytes: 2000,
    authenticate: async (secret: string): Promise<AuthenticateResult> =>
      secret === SECRET
        ? { ok: true, caller: KEY }
        : { ok: false, error: { code: "invalid_key", message: "The API key is not valid." } },
    authenticatePerson: async (request: Request): Promise<PersonAuthResult> => {
      people.push(request);
      return (
        who ?? {
          ok: true,
          person: PERSON,
          user: { id: "usr_person", name: "A", email: "a@example.org" },
        }
      );
    },
    getAccount: async (caller: KeyCaller) => {
      accountReads.push(caller);
      return {
        ok: true,
        account: { id: caller.accountId, name: "Example", createdAt: new Date(0) },
      };
    },
    listKeys: async (caller: KeyCaller) => {
      keyListReads.push(caller);
      return { ok: true, keys: [], nextCursor: null };
    },
    getLimits: async () => {
      throw new Error("A person must not reach the limits route.");
    },
    createList: async () => {
      throw new Error("A person must not write.");
    },
  } as unknown as AppDeps;
  return { app: createApp(deps), accountReads, keyListReads, people };
}

const get = (
  app: ReturnType<typeof makeApp>["app"],
  path: string,
  headers: Record<string, string>,
) => app.request(path, { headers });

describe("a signed-in person reads with the cookie", () => {
  it("reads a route with the scopes of the role, as a reader of the person's account", async () => {
    const m = makeApp();
    const res = await get(m.app, "/v1/account", { cookie: "a=b" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { id: string }).id).toBe("acc_person");
    expect(m.accountReads[0]).toMatchObject({
      accountId: "acc_person",
      keyId: "usr_person",
      scopes: expect.arrayContaining(["account:read"]),
    });
    expect(m.people[0]?.headers.get("cookie")).toBe("a=b");
  });

  it("gives the scopes of the role: a marketer may not read the list of keys", async () => {
    const m = makeApp();
    const res = await get(m.app, "/v1/keys", { cookie: "a=b" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("missing_scope");
    expect(m.keyListReads).toHaveLength(0);
  });

  it("lets an owner read the list of keys", async () => {
    const m = makeApp({
      ok: true,
      person: { ...PERSON, role: "owner" },
      user: { id: "usr_person", name: "A", email: "a@example.org" },
    });
    const res = await get(m.app, "/v1/keys", { cookie: "a=b" });
    expect(res.status).toBe(200);
    expect(m.keyListReads[0]?.scopes).toContain("keys:read");
  });

  it("reads a route that has an ID in its path, and answers 404 for an ID that is not valid", async () => {
    const m = makeApp();
    const res = await get(m.app, "/v1/emails/not-an-id", { cookie: "a=b" });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "message_not_found",
    );
    expect(m.people).toHaveLength(1);
  });

  it("answers 401 not_signed_in when the cookie is not a sign-in", async () => {
    const m = makeApp({
      ok: false,
      error: { code: "not_signed_in", message: "Sign in to do this." },
    });
    const res = await get(m.app, "/v1/account", { cookie: "a=b" });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_signed_in");
    expect(m.accountReads).toHaveLength(0);
  });

  it("answers invalid_key, and never looks at a cookie, when there is none", async () => {
    const m = makeApp();
    const res = await get(m.app, "/v1/account", {});
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_key");
    expect(m.people).toHaveLength(0);
  });

  it("lets a key in the header win, and does not look at the cookie", async () => {
    const m = makeApp();
    const res = await get(m.app, "/v1/account", {
      authorization: `Bearer ${SECRET}`,
      cookie: "a=b",
    });
    expect(((await res.json()) as { id: string }).id).toBe("acc_key");
    expect(m.people).toHaveLength(0);
  });

  it("does not fall back to the cookie when a key is wrong or the header is not a key", async () => {
    for (const authorization of [`Bearer sk_${"B".repeat(43)}`, "Basic abc", "nonsense", ""]) {
      const m = makeApp();
      const res = await get(m.app, "/v1/account", { authorization, cookie: "a=b" });
      expect(res.status, authorization).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_key");
      expect(m.people).toHaveLength(0);
    }
  });

  it("does not take the cookie on the limits route, which is for a key", async () => {
    const m = makeApp();
    const res = await get(m.app, "/v1/account/limits", { cookie: "a=b" });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_key");
    expect(m.people).toHaveLength(0);
  });

  // Changed on purpose (D-146): a cookie may now change things, with the scopes of the role. What
  // stays true is that nothing changes without a real sign-in. The positive cases are in
  // `person-writes-app.test.ts`.
  it("never changes anything without a real sign-in", async () => {
    const headers = {
      origin: "https://app.example.test",
      "content-type": "application/json",
    };
    const body = JSON.stringify({ name: "Example" });
    // No cookie and no key: the same answer as for any other call without a key, and the person
    // is never looked up.
    const none = makeApp();
    const bare = await none.app.request("/v1/lists", { method: "POST", headers, body });
    expect(bare.status).toBe(401);
    expect(((await bare.json()) as { error: { code: string } }).error.code).toBe("invalid_key");
    expect(none.people).toHaveLength(0);
    // A cookie that is not a sign-in: not_signed_in, and core is not reached (the fake throws).
    const bad = makeApp({
      ok: false,
      error: { code: "not_signed_in", message: "Sign in to do this." },
    });
    const res = await bad.app.request("/v1/lists", {
      method: "POST",
      headers: { ...headers, cookie: "a=b" },
      body,
    });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_signed_in");
    expect(bad.people).toHaveLength(1);
  });

  it("allows only GET, and not the excluded paths", () => {
    expect(isPersonReadable("get", "/v1/emails/{id}")).toBe(true);
    expect(isPersonReadable("GET", "/v1/emails")).toBe(true);
    for (const method of ["post", "put", "patch", "delete"]) {
      expect(isPersonReadable(method, "/v1/emails")).toBe(false);
    }
    for (const path of PERSON_READ_EXCLUDED) expect(isPersonReadable("get", path)).toBe(false);
    expect(PERSON_READ_EXCLUDED).toEqual(["/v1/account/limits"]);
  });
});
