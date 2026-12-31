import { describe, expect, it } from "vitest";
import { AUTH_ROUTES, createAuthApp, MAX_AUTH_BODY_BYTES } from "./auth-app.js";

const BASE = "https://api.example.test";

// A handler that remembers what it was asked and gives the answer that the test chose.
function app(answer: () => Response | Promise<Response> = () => Response.json({ ok: true })) {
  const seen: Request[] = [];
  const handled = createAuthApp({
    handle: async (request) => {
      seen.push(request);
      return answer();
    },
  });
  return { app: handled, seen };
}

const post = (path: string, body = "{}", headers: Record<string, string> = {}) =>
  new Request(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(body.length),
      ...headers,
    },
    body,
  });

const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; message: string } }).error;

describe("the sign-in door", () => {
  it("passes the four open routes to the library", async () => {
    for (const route of AUTH_ROUTES) {
      const { app: door, seen } = app();
      const request =
        route.method === "GET" ? new Request(`${BASE}${route.path}`) : post(route.path);
      const response = await door.fetch(request);
      expect(response.status, route.path).toBe(200);
      expect(seen, route.path).toHaveLength(1);
    }
  });

  it("answers 404 in our error shape for every other path, and never asks the library", async () => {
    const paths = [
      "/auth",
      "/auth/",
      "/auth/change-email",
      "/auth/list-sessions",
      "/auth/request-password-reset",
      "/auth/reset-password",
      "/auth/send-verification-email",
      "/auth/verify-email",
      "/auth/delete-user",
      "/auth/update-user",
      "/auth/sign-in/email/",
      "/auth/sign-in/social",
      "/auth/ok",
      "/auth/sign-up/email/extra",
    ];
    for (const path of paths) {
      const { app: door, seen } = app();
      const response = await door.fetch(post(path));
      expect(response.status, path).toBe(404);
      expect((await errorOf(response)).code, path).toBe("not_found");
      expect(seen, path).toHaveLength(0);
    }
  });

  it("answers 405 with an Allow header when the method is wrong", async () => {
    for (const route of AUTH_ROUTES) {
      const wrong = route.method === "GET" ? "POST" : "GET";
      const { app: door, seen } = app();
      const response = await door.fetch(
        new Request(`${BASE}${route.path}`, {
          method: wrong,
          ...(wrong === "POST" ? { body: "{}", headers: { "content-length": "2" } } : {}),
        }),
      );
      expect(response.status, route.path).toBe(405);
      expect(response.headers.get("allow"), route.path).toBe(route.method);
      expect((await errorOf(response)).code).toBe("method_not_allowed");
      expect(seen).toHaveLength(0);
    }
  });

  it("refuses a body that is too big or has no length, before it reads it", async () => {
    const big = "x".repeat(MAX_AUTH_BODY_BYTES + 1);
    const { app: door, seen } = app();
    const tooBig = await door.fetch(post("/auth/sign-in/email", big));
    expect(tooBig.status).toBe(413);
    expect((await errorOf(tooBig)).code).toBe("request_too_large");
    const noLength = await door.fetch(
      new Request(`${BASE}/auth/sign-in/email`, { method: "POST", body: "{}" }),
    );
    expect(noLength.status).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it("takes a body of exactly the largest size", async () => {
    const { app: door, seen } = app();
    const response = await door.fetch(post("/auth/sign-in/email", "x".repeat(MAX_AUTH_BODY_BYTES)));
    expect(response.status).toBe(200);
    expect(seen).toHaveLength(1);
  });

  it("changes a refusal of the library into our error shape, by status", async () => {
    const cases: Array<[number, string]> = [
      [400, "invalid_request"],
      [401, "invalid_credentials"],
      [403, "invalid_origin"],
      [404, "not_found"],
      [422, "invalid_request"],
      [429, "too_many_requests"],
    ];
    for (const [status, code] of cases) {
      const { app: door } = app(() =>
        Response.json({ code: "LIBRARY_CODE", message: "Words of the library." }, { status }),
      );
      const response = await door.fetch(post("/auth/sign-in/email"));
      expect(response.status, String(status)).toBe(status === 400 || status === 422 ? 400 : status);
      const error = await errorOf(response);
      expect(error.code, String(status)).toBe(code);
      expect(error.message).toBe("Words of the library.");
      expect(JSON.stringify(error)).not.toContain("LIBRARY_CODE");
    }
  });

  it("gives a plain message when the library gives none, and hides a fault of its own", async () => {
    const { app: door } = app(() => new Response("not json", { status: 400 }));
    const plain = await door.fetch(post("/auth/sign-in/email"));
    expect((await errorOf(plain)).message).toBe(
      "The request was not accepted. Check it and try again.",
    );
    const { app: broken } = app(() =>
      Response.json({ message: "A secret detail of the fault." }, { status: 500 }),
    );
    const fault = await broken.fetch(post("/auth/sign-in/email"));
    expect(fault.status).toBe(500);
    const error = await errorOf(fault);
    expect(error.code).toBe("internal_error");
    expect(error.message).not.toContain("secret");
  });

  it("answers 500 when the library throws, and logs no detail of the call", async () => {
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    try {
      const { app: door } = app(() => {
        throw new Error("secret-person@example.org typed this");
      });
      const response = await door.fetch(post("/auth/sign-in/email"));
      expect(response.status).toBe(500);
      expect((await errorOf(response)).code).toBe("internal_error");
    } finally {
      console.error = original;
    }
    expect(logged.join("\n")).toContain("auth_error");
    expect(logged.join("\n")).not.toContain("secret-person");
  });

  it("keeps the cookies of a good answer, and marks every answer as private", async () => {
    const { app: door } = app(
      () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "set-cookie": "__Secure-auth.session_token=abc; HttpOnly; Secure" },
        }),
    );
    const response = await door.fetch(post("/auth/sign-in/email"));
    expect(response.headers.get("set-cookie")).toContain("session_token=abc");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const refused = await app(() => Response.json({}, { status: 401 })).app.fetch(
      post("/auth/sign-in/email"),
    );
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(refused.headers.get("set-cookie")).toBeNull();
  });

  it("lists only the four routes that the product promises", () => {
    expect(AUTH_ROUTES.map((route) => `${route.method} ${route.path}`)).toEqual([
      "POST /auth/sign-up/email",
      "POST /auth/sign-in/email",
      "POST /auth/sign-out",
      "GET /auth/get-session",
    ]);
  });
});
