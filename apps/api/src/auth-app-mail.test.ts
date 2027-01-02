import { describe, expect, it } from "vitest";
import {
  AUTH_ROUTES,
  createAuthApp,
  EMAIL_CHECK_ROUTES,
  MAX_AUTH_BODY_BYTES,
  PASSWORD_RESET_ROUTES,
} from "./auth-app.js";

// The two groups of sign-in routes that open only with system mail (D-152).
const BASE = "https://api.example.test";

function app(flags: { passwordReset?: boolean; emailCheck?: boolean }) {
  const seen: Request[] = [];
  const door = createAuthApp({
    ...flags,
    handle: async (request) => {
      seen.push(request);
      return Response.json({ ok: true });
    },
  });
  return { door, seen };
}

const post = (path: string, body = "{}") =>
  new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(body.length) },
    body,
  });
const get = (path: string) => new Request(`${BASE}${path}`);
const request = (route: { method: string; path: string }) =>
  route.method === "GET" ? get(route.path) : post(route.path);
const code = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

const TOKEN_PATH = "/auth/reset-password/abcdefghijklmnopqrstuvwx";

describe("routes that need system mail", () => {
  it("answer 404 when nothing is turned on, and never ask the library", async () => {
    const { door, seen } = app({});
    for (const route of [
      ...PASSWORD_RESET_ROUTES,
      ...EMAIL_CHECK_ROUTES,
      { method: "GET", path: TOKEN_PATH },
    ]) {
      const response = await door.fetch(request(route));
      expect(response.status, route.path).toBe(404);
      expect(await code(response), route.path).toBe("not_found");
    }
    expect(seen).toHaveLength(0);
  });

  it("open the reset routes alone when only the reset is on", async () => {
    const { door, seen } = app({ passwordReset: true });
    for (const route of [...PASSWORD_RESET_ROUTES, { method: "GET", path: TOKEN_PATH }]) {
      expect((await door.fetch(request(route))).status, route.path).toBe(200);
    }
    for (const route of EMAIL_CHECK_ROUTES) {
      expect((await door.fetch(request(route))).status, route.path).toBe(404);
    }
    expect(seen).toHaveLength(PASSWORD_RESET_ROUTES.length + 1);
  });

  it("open the email check routes alone when only the check is on", async () => {
    const { door, seen } = app({ emailCheck: true });
    for (const route of EMAIL_CHECK_ROUTES) {
      expect((await door.fetch(request(route))).status, route.path).toBe(200);
    }
    for (const route of [...PASSWORD_RESET_ROUTES, { method: "GET", path: TOKEN_PATH }]) {
      expect((await door.fetch(request(route))).status, route.path).toBe(404);
    }
    expect(seen).toHaveLength(EMAIL_CHECK_ROUTES.length);
  });

  it("keep the four always-open routes open in every setup", async () => {
    for (const flags of [
      {},
      { passwordReset: true },
      { emailCheck: true },
      { passwordReset: true, emailCheck: true },
    ]) {
      const { door } = app(flags);
      for (const route of AUTH_ROUTES) {
        expect((await door.fetch(request(route))).status, route.path).toBe(200);
      }
    }
  });

  it("take a token of letters, digits, dash and underscore, and nothing else", async () => {
    const { door, seen } = app({ passwordReset: true });
    for (const good of ["a", "A1_-b", "x".repeat(128)]) {
      expect((await door.fetch(get(`/auth/reset-password/${good}`))).status, good).toBe(200);
    }
    const before = seen.length;
    for (const bad of ["", "x".repeat(129), "a/b", "a%2Fb", "a.b", "a b", "..", "a%00"]) {
      const response = await door.fetch(get(`/auth/reset-password/${bad}`));
      expect(response.status, bad).toBe(404);
    }
    expect(seen.length).toBe(before);
  });

  it("answer 405 with an Allow header for the wrong method", async () => {
    const { door, seen } = app({ passwordReset: true, emailCheck: true });
    for (const route of [
      ...PASSWORD_RESET_ROUTES,
      ...EMAIL_CHECK_ROUTES,
      { method: "GET", path: TOKEN_PATH },
    ]) {
      const wrong = route.method === "GET" ? "POST" : "GET";
      const response = await door.fetch(
        new Request(`${BASE}${route.path}`, {
          method: wrong,
          ...(wrong === "POST" ? { body: "{}", headers: { "content-length": "2" } } : {}),
        }),
      );
      expect(response.status, route.path).toBe(405);
      expect(response.headers.get("allow"), route.path).toBe(route.method);
    }
    expect(seen).toHaveLength(0);
  });

  it("refuse a body that is too big or has no length, before the library reads it", async () => {
    const { door, seen } = app({ passwordReset: true, emailCheck: true });
    for (const route of [
      ...PASSWORD_RESET_ROUTES,
      ...EMAIL_CHECK_ROUTES.filter((r) => r.method === "POST"),
    ]) {
      const big = await door.fetch(post(route.path, "x".repeat(MAX_AUTH_BODY_BYTES + 1)));
      expect(big.status, route.path).toBe(413);
      const none = await door.fetch(
        new Request(`${BASE}${route.path}`, { method: "POST", body: "{}" }),
      );
      expect(none.status, route.path).toBe(413);
    }
    expect(seen).toHaveLength(0);
  });

  it("pass a redirect of the library on to the person, with no caching", async () => {
    const door = createAuthApp({
      passwordReset: true,
      handle: async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://app.example.test/reset?token=t" },
        }),
    });
    const response = await door.fetch(get(TOKEN_PATH));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://app.example.test/reset?token=t");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("say 401 with a plain message when the address is not confirmed yet", async () => {
    const door = createAuthApp({
      emailCheck: true,
      handle: async () =>
        Response.json(
          { code: "EMAIL_NOT_VERIFIED", message: "Email not verified" },
          { status: 403 },
        ),
    });
    const response = await door.fetch(post("/auth/sign-in/email"));
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("invalid_credentials");
    expect(body.error.message).toContain("Confirm your email address");
  });

  it("keep 403 invalid_origin for every other 403 of the library", async () => {
    const door = createAuthApp({
      emailCheck: true,
      handle: async () =>
        Response.json({ code: "INVALID_ORIGIN", message: "Invalid origin" }, { status: 403 }),
    });
    const response = await door.fetch(post("/auth/sign-in/email"));
    expect(response.status).toBe(403);
    expect(await code(response)).toBe("invalid_origin");
  });

  it("change a refusal of the library into our error shape", async () => {
    const door = createAuthApp({
      passwordReset: true,
      handle: async () =>
        Response.json({ message: "Reset password isn't enabled" }, { status: 400 }),
    });
    const response = await door.fetch(post("/auth/request-password-reset"));
    expect(response.status).toBe(400);
    expect(await code(response)).toBe("invalid_request");
  });
});
