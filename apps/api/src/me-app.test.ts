import type { PersonCaller } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type AppDeps, createApp, type PersonAuthResult } from "./app.js";

// The route GET /v1/me (D-139). Every other dependency is left out, so a route that calls one fails
// the test.
const PERSON: PersonCaller = {
  kind: "person",
  accountId: "acc_example",
  userId: "usr_example",
  role: "marketer",
};
const USER = { id: "usr_example", name: "Asha Example", email: "asha@example.org" };

function makeApp(result?: PersonAuthResult) {
  const seen: Request[] = [];
  const deps = {
    maxRequestBytes: 5000,
    authenticate: async () => {
      throw new Error("GET /v1/me must not look for a key.");
    },
    authenticatePerson: async (request: Request): Promise<PersonAuthResult> => {
      seen.push(request);
      return result ?? { ok: true, person: PERSON, user: USER };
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
    // GET /v1/me lists the accounts of the person (D-153).
    listMyAccounts: async () => [{ id: "acc_example", name: "Example account", role: "marketer" }],
  } as unknown as AppDeps;
  return { seen, app: createApp(deps) };
}

describe("GET /v1/me", () => {
  it("answers 200 with the person, the account and the role", async () => {
    const { app, seen } = makeApp();
    const res = await app.request("/v1/me");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: "usr_example",
      accountId: "acc_example",
      role: "marketer",
      name: "Asha Example",
      email: "asha@example.org",
      accounts: [{ id: "acc_example", name: "Example account", role: "marketer" }],
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(seen).toHaveLength(1);
  });

  it("gives the whole request to the person check, so it can see the cookie and the origin", async () => {
    const { app, seen } = makeApp();
    await app.request("/v1/me", { headers: { cookie: "a=b", origin: "https://app.example.test" } });
    expect(seen[0]?.headers.get("cookie")).toBe("a=b");
    expect(seen[0]?.headers.get("origin")).toBe("https://app.example.test");
    expect(seen[0]?.method).toBe("GET");
  });

  it("answers 401 not_signed_in, and shows nothing of the person", async () => {
    const { app } = makeApp({
      ok: false,
      error: { code: "not_signed_in", message: "Sign in to do this." },
    });
    const res = await app.request("/v1/me");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "not_signed_in", message: "Sign in to do this." },
    });
  });

  it("answers 403 invalid_origin and 500 when sign-in is not set up", async () => {
    const origin = await makeApp({
      ok: false,
      error: { code: "invalid_origin", message: "From the dashboard only." },
    }).app.request("/v1/me");
    expect(origin.status).toBe(403);
    const broken = await makeApp({
      ok: false,
      error: { code: "server_misconfigured", message: "Sign-in is not set up yet." },
    }).app.request("/v1/me");
    expect(broken.status).toBe(500);
  });

  it("never takes an API key: a key in the header does not sign anyone in", async () => {
    const { app } = makeApp({
      ok: false,
      error: { code: "not_signed_in", message: "Sign in to do this." },
    });
    const res = await app.request("/v1/me", {
      headers: { authorization: `Bearer sk_${"A".repeat(43)}` },
    });
    expect(res.status).toBe(401);
  });

  it("refuses a query it does not know, as the other reads do", async () => {
    const { app } = makeApp();
    const res = await app.request("/v1/me?extra=1");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("invalid_request");
  });

  it("answers 405 with Allow: GET for any other method", async () => {
    const { app } = makeApp();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await app.request("/v1/me", { method });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("GET");
    }
  });
});
