import { Hono } from "hono";
import { type ApiError, errorBody, statusFor } from "./errors.js";

// The sign-in door (D-139). A person signs up, signs in, signs out and asks if they are signed in.
// Only these four routes are open. The library behind them has more (changing an address, listing
// sessions, a reset by email), and none of those is a promise of this API: they answer 404.
//
// It has its own file and its own settings, like the unsubscribe page and the tracking links, so a
// bad sign-in setting never stops `/v1`, and a bad `/v1` setting never stops a sign-in.
export const AUTH_ROUTES = [
  { method: "POST", path: "/auth/sign-up/email" },
  { method: "POST", path: "/auth/sign-in/email" },
  { method: "POST", path: "/auth/sign-out" },
  { method: "GET", path: "/auth/get-session" },
] as const;

// A sign-in body is a few short fields. Anything bigger is refused before it is read.
export const MAX_AUTH_BODY_BYTES = 4096;

export type AuthAppDeps = {
  // The handler of the library, which answers one request.
  handle: (request: Request) => Promise<Response>;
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
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === "string" && body.message !== "") message = body.message;
  } catch {
    // The library gave no JSON. The plain message stays.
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
  app.all("/auth/*", async (c) => {
    const { pathname } = new URL(c.req.url);
    const route = AUTH_ROUTES.find((candidate) => candidate.path === pathname);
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
