import type { UnsubscribeByMessageResult, UnsubscribeTarget } from "@altsend/core";
import { readUnsubscribeToken, type UnsubscribeConfig } from "@altsend/email";
import { Hono } from "hono";
import {
  confirmPage,
  donePage,
  errorPage,
  invalidLinkPage,
  methodNotAllowedPage,
  PAGE_CSP,
} from "./unsubscribe-page.js";

// The unsubscribe route (D-051). A link in a marketing email is https://<tracking host>/unsubscribe/<token>
// (D-024). The token is the email's ID and a signature, so nobody can make a link for an email that
// is not theirs.
//
// - GET only shows a page. It never changes anything, because link scanners and mail programs
//   open every link in an email with a GET.
// - POST unsubscribes. A mail program sends a POST by itself for "one-click unsubscribe" (RFC 8058,
//   the List-Unsubscribe-Post header), and the button on the page sends one too. The body is not
//   read, so the program's `List-Unsubscribe=One-Click` and the button both work.
// - A link that is wrong in any way, and a link for an email that is gone, give the same answer.
//
// Everything outside comes in through `deps`, so the tests need no database.
export type UnsubscribeAppDeps = {
  config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">;
  find: (messageId: string) => Promise<UnsubscribeTarget | null>;
  unsubscribe: (messageId: string) => Promise<UnsubscribeByMessageResult>;
};

export function createUnsubscribeApp(deps: UnsubscribeAppDeps) {
  const app = new Hono();

  // Every answer is private, is never cached and is never framed. The address holds the token, so
  // the page must not pass it on in a Referer header, and a search engine must not keep it.
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", PAGE_CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", "noindex");
  });

  // The signed email ID of a link, or null for any link that is not right.
  const messageIdOf = (token: string | undefined) =>
    token === undefined ? Promise.resolve(null) : readUnsubscribeToken(deps.config, token);

  app.get("/unsubscribe/:token", async (c) => {
    const messageId = await messageIdOf(c.req.param("token"));
    if (messageId === null) return c.html(invalidLinkPage(), 404);
    const target = await deps.find(messageId);
    if (target === null) return c.html(invalidLinkPage(), 404);
    return c.html(confirmPage(target.sender), 200);
  });

  app.post("/unsubscribe/:token", async (c) => {
    const messageId = await messageIdOf(c.req.param("token"));
    if (messageId === null) return c.html(invalidLinkPage(), 404);
    const result = await deps.unsubscribe(messageId);
    if (result.ok) return c.html(donePage(result.sender), 200);
    // The email is gone: the same answer as a bad link. Any other error is ours.
    if (result.error.code === "message_not_found") return c.html(invalidLinkPage(), 404);
    console.error(JSON.stringify({ event: "unsubscribe_failed", code: result.error.code }));
    return c.html(errorPage(), 500);
  });

  app.all("/unsubscribe/:token", (c) => {
    c.header("Allow", "GET, HEAD, POST");
    return c.html(methodNotAllowedPage(), 405);
  });

  app.notFound((c) => c.html(invalidLinkPage(), 404));

  // An error we did not plan for. The answer and the log say nothing about the cause, because
  // the text of an error could quote an address.
  app.onError((error, c) => {
    console.error(
      JSON.stringify({
        event: "unsubscribe_error",
        name: error instanceof Error ? error.name : "UnknownError",
      }),
    );
    return c.html(errorPage(), 500);
  });

  return app;
}
