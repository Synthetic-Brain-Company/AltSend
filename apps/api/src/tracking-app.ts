import type { RecordEngagementInput } from "@altsend/core";
import { readClickToken, readOpenToken, type UnsubscribeConfig } from "@altsend/email";
import { Hono } from "hono";

// The open and click routes (D-136). A marketing email can carry a one-pixel picture
// (`/t/o/<token>`) and links that go through `/t/c/<token>`. The token is signed (see
// `packages/email/src/tracking.ts`), so nobody can use these routes to send a person to an address
// of their own choice, and nobody can record an open for an email that is not theirs.
//
// - An open always answers with the picture, for any token. A bad token cannot be told from a good
//   one, so nobody can learn which emails exist.
// - A click goes to the address that is inside the signed token, and nowhere else. A bad token
//   gets a plain "not valid" answer.
// - Only GET records. A HEAD request, which a scanner may send first, gets the same answer and
//   records nothing.
// - A failed save never stops the answer: the person still sees the picture or reaches the page.
//
// Everything outside comes in through `deps`, so the tests need no database.

export type TrackingAppDeps = {
  config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">;
  now: () => Date;
  record: (input: Omit<RecordEngagementInput, "machine">) => Promise<{ ok: boolean }>;
};

// A transparent one-pixel GIF.
const PIXEL = Uint8Array.from(
  atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"),
  (char) => char.charCodeAt(0),
);

// What Cloudflare tells us about the request, when it is there.
type RequestInfo = { cf?: { asOrganization?: unknown } };

function networkOf(request: Request): string | null {
  const name = (request as unknown as RequestInfo).cf?.asOrganization;
  return typeof name === "string" && name !== "" ? name : null;
}

export function createTrackingApp(deps: TrackingAppDeps) {
  const app = new Hono();

  // Every answer is private and is never cached, so each open and click reaches us. The address
  // holds the token, so it must not pass on in a Referer header, and a search engine must not keep it.
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store, max-age=0");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", "noindex");
  });

  const save = async (input: Omit<RecordEngagementInput, "machine">): Promise<void> => {
    try {
      const result = await deps.record(input);
      if (!result.ok) console.error(JSON.stringify({ event: "tracking_not_saved" }));
    } catch {
      // The error is not logged: its text could hold part of a query.
      console.error(JSON.stringify({ event: "tracking_record_failed" }));
    }
  };

  app.get("/t/o/:token", async (c) => {
    const messageId = await readOpenToken(deps.config, c.req.param("token"));
    if (messageId !== null && c.req.method === "GET") {
      await save({
        messageId,
        type: "opened",
        at: deps.now(),
        userAgent: c.req.header("user-agent") ?? null,
        network: networkOf(c.req.raw),
      });
    }
    return c.body(PIXEL, 200, { "Content-Type": "image/gif" });
  });

  app.get("/t/c/:token", async (c) => {
    const target = await readClickToken(deps.config, c.req.param("token"));
    if (target === null) return c.text("This link is not valid.", 404);
    if (c.req.method === "GET") {
      await save({
        messageId: target.messageId,
        type: "clicked",
        at: deps.now(),
        userAgent: c.req.header("user-agent") ?? null,
        network: networkOf(c.req.raw),
        linkKey: target.linkKey,
      });
    }
    // The only address that this route ever goes to is the one that the signature covers.
    return c.redirect(target.url, 302);
  });

  app.all("/t/o/:token", (c) => {
    c.header("Allow", "GET, HEAD");
    return c.text("This method is not allowed here.", 405);
  });
  app.all("/t/c/:token", (c) => {
    c.header("Allow", "GET, HEAD");
    return c.text("This method is not allowed here.", 405);
  });

  app.notFound((c) => c.text("This link is not valid.", 404));

  // An error we did not plan for. The answer and the log say nothing about the cause.
  app.onError((error, c) => {
    console.error(
      JSON.stringify({
        event: "tracking_error",
        name: error instanceof Error ? error.name : "UnknownError",
      }),
    );
    return c.text("Something went wrong. Try again later.", 500);
  });

  return app;
}
