import { Hono } from "hono";
import { type ApiError, errorBody, statusFor } from "./errors.js";

// The sign-in door (D-139). A person signs up, signs in, signs out and asks if they are signed in.
// Only these four routes are always open. The library behind them has more (changing an address,
// listing sessions), and none of those is a promise of this API: they answer 404.
//
// Two more groups open only when the setup sends email (D-152): a reset of the password, and the
// check of an email address. With no system mail, they answer 404 like any other route.
//
// It has its own file and its own settings, like the unsubscribe page and the tracking links, so a
// bad sign-in setting never stops `/v1`, and a bad `/v1` setting never stops a sign-in.
export const AUTH_ROUTES = [
  { method: "POST", path: "/auth/sign-up/email" },
  { method: "POST", path: "/auth/sign-in/email" },
  { method: "POST", path: "/auth/sign-out" },
  { method: "GET", path: "/auth/get-session" },
] as const;

// Open when system mail is set up (D-152). The link in the email goes to the GET route with the
// token at the end, and the library sends the person on to the dashboard.
export const PASSWORD_RESET_ROUTES = [
  { method: "POST", path: "/auth/request-password-reset" },
  { method: "POST", path: "/auth/reset-password" },
] as const;
const PASSWORD_RESET_LINK = /^\/auth\/reset-password\/[A-Za-z0-9_-]{1,128}$/;

// Open when system mail is set up and the email check is on (D-152).
export const EMAIL_CHECK_ROUTES = [
  { method: "POST", path: "/auth/send-verification-email" },
  { method: "GET", path: "/auth/verify-email" },
] as const;

type OpenRoute = { method: "GET" | "POST"; path: string };

// A sign-in body is a few short fields. Anything bigger is refused before it is read.
export const MAX_AUTH_BODY_BYTES = 4096;

export type AuthAppDeps = {
  // The handler of the library, which answers one request.
  handle: (request: Request) => Promise<Response>;
  // The reset of a password by email is open (D-152). Default: closed.
  passwordReset?: boolean;
  // The check of an email address is open (D-152). Default: closed.
  emailCheck?: boolean;
};

const answer = (error: ApiError, extra: Record<string, string> = {}) =>
  Response.json(errorBody(error), {
    status: statusFor(error.code),
    headers: { "Cache-Control": "no-store", ...extra },
  });

// The library answers a refusal in its own shape. Ours is one shape for every route (CLAUDE.md).
function codeFor(status: number): ApiError["code"] {
  if (status === 401) return "invalid_credentials";
  if (status === 403) return "invalid_origin";
  if (status === 404) return "not_found";
  if (status === 429) return "too_many_requests";
  if (status >= 500) return "internal_error";
  return "invalid_request";
}

async function ours(response: Response): Promise<Response> {
  if (response.status < 400) {
    const out = new Response(response.body, response);
    out.headers.set("Cache-Control", "no-store");
    return out;
  }
  let message = "The request was not accepted. Check it and try again.";
  let libraryCode: unknown;
  try {
    const body = (await response.json()) as { message?: unknown; code?: unknown };
    if (typeof body.message === "string" && body.message !== "") message = body.message;
    libraryCode = body.code;
  } catch {
    // The library gave no JSON. The plain message stays.
  }
  // A person who has not opened the link of the email check (D-152). The library answers 403,
  // which in our shape means a bad web address. Here the password was right and the address is not
  // confirmed yet, so the answer is a sign-in refusal that says what to do.
  if (response.status === 403 && libraryCode === "EMAIL_NOT_VERIFIED") {
    return answer({
      code: "invalid_credentials",
      message: "Confirm your email address first. We sent you a link. Open it, then sign in.",
    });
  }
  // Sign-up is by invite only (D-154). The person is told what to do. The answer is the same for
  // every address without an invite.
  if (response.status === 403 && libraryCode === "SIGN_UP_CLOSED") {
    return answer({
      code: "sign_up_closed",
      message: "Sign-up is by invite only. Ask the owner of the team for an invite.",
    });
  }
  const code = codeFor(response.status);
  const out = answer({
    code,
    message:
      code === "internal_error" ? "Something went wrong on our side. Try again later." : message,
  });
  // A refusal can still set a cookie (a rate limit does not, a failed sign-in does not): keep none.
  return out;
}

export function createAuthApp(deps: AuthAppDeps) {
  const app = new Hono();
  const open: OpenRoute[] = [
    ...AUTH_ROUTES,
    ...(deps.passwordReset === true ? PASSWORD_RESET_ROUTES : []),
    ...(deps.emailCheck === true ? EMAIL_CHECK_ROUTES : []),
  ];
  const find = (pathname: string): OpenRoute | undefined => {
    const exact = open.find((candidate) => candidate.path === pathname);
    if (exact) return exact;
    // The one route with a token in its path.
    if (deps.passwordReset === true && PASSWORD_RESET_LINK.test(pathname)) {
      return { method: "GET", path: pathname };
    }
    return undefined;
  };
  app.all("/auth/*", async (c) => {
    const { pathname } = new URL(c.req.url);
    const route = find(pathname);
    if (!route) {
      return answer({ code: "not_found", message: "There is no route at this address." });
    }
    if (c.req.method !== route.method) {
      return answer(
        { code: "method_not_allowed", message: `Use ${route.method} for this route.` },
        { Allow: route.method },
      );
    }
    let request = c.req.raw;
    if (route.method === "POST") {
      const length = Number(request.headers.get("content-length") ?? Number.NaN);
      if (!Number.isInteger(length) || length < 0 || length > MAX_AUTH_BODY_BYTES) {
        return answer({
          code: "request_too_large",
          message: `Send a body of at most ${MAX_AUTH_BODY_BYTES} bytes, with a Content-Length header.`,
        });
      }
    }
    try {
      request = new Request(request);
      return await ours(await deps.handle(request));
    } catch (error) {
      // The log names the kind of fault and nothing that a person typed.
      console.error(
        JSON.stringify({
          event: "auth_error",
          kind: error instanceof Error ? error.name : "unknown",
        }),
      );
      return answer({
        code: "internal_error",
        message: "Something went wrong on our side. Try again later.",
      });
    }
  });
  return app;
}
