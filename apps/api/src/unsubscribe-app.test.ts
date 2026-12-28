import type { UnsubscribeByMessageResult, UnsubscribeTarget } from "@altsend/core";
import { buildUnsubscribeLink } from "@altsend/email";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUnsubscribeApp, type UnsubscribeAppDeps } from "./unsubscribe-app.js";

// Made-up values.
const config = {
  baseUrl: "https://links.example.com",
  secret: "example-secret-0123456789-abcdefghijkl",
};
const oldSecret = "old-example-secret-9876543210-zyxwvutsr";
const MESSAGE_ID = "msg_example123";
const ADDRESS = "reader@example.org";

type Fakes = {
  deps: UnsubscribeAppDeps;
  found: string[];
  unsubscribed: string[];
};

function makeFakes(
  options: {
    target?: UnsubscribeTarget | null;
    result?: UnsubscribeByMessageResult;
    previousSecrets?: string[];
  } = {},
): Fakes {
  const fakes: Fakes = {
    deps: undefined as unknown as UnsubscribeAppDeps,
    found: [],
    unsubscribed: [],
  };
  const target =
    options.target === undefined
      ? { accountId: "acc_example", email: ADDRESS, sender: "Example Shop" }
      : options.target;
  fakes.deps = {
    config: {
      secret: config.secret,
      ...(options.previousSecrets === undefined
        ? {}
        : { previousSecrets: options.previousSecrets }),
    },
    find: async (messageId) => {
      fakes.found.push(messageId);
      return target;
    },
    unsubscribe: async (messageId) => {
      fakes.unsubscribed.push(messageId);
      return options.result ?? { ok: true, sender: "Example Shop" };
    },
  };
  return fakes;
}

const tokenFor = async (messageId = MESSAGE_ID, secret = config.secret) => {
  const link = await buildUnsubscribeLink({ baseUrl: config.baseUrl, secret }, messageId);
  return link.slice(link.indexOf("/unsubscribe/") + "/unsubscribe/".length);
};

const request = (fakes: Fakes, method: string, path: string, init: RequestInit = {}) =>
  createUnsubscribeApp(fakes.deps).fetch(
    new Request(`https://links.example.com${path}`, { method, ...init }),
  );

describe("the unsubscribe route", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("GET (a person opens the link, or a scanner does)", () => {
    it("shows the confirm page with the sender, and changes nothing", async () => {
      const fakes = makeFakes();
      const response = await request(fakes, "GET", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      const html = await response.text();
      expect(html).toContain("Example Shop");
      expect(html).toContain('<form method="post">');
      expect(html).toContain('<button type="submit">Unsubscribe</button>');
      expect(fakes.found).toEqual([MESSAGE_ID]);
      expect(fakes.unsubscribed).toEqual([]);
    });

    it("never shows the email address", async () => {
      const fakes = makeFakes();
      const html = await (await request(fakes, "GET", `/unsubscribe/${await tokenFor()}`)).text();
      expect(html).not.toContain(ADDRESS);
    });

    it("escapes a sender name that holds markup", async () => {
      const fakes = makeFakes({
        target: {
          accountId: "acc_example",
          email: ADDRESS,
          sender: '<script>alert("x")</script> & Co',
        },
      });
      const html = await (await request(fakes, "GET", `/unsubscribe/${await tokenFor()}`)).text();
      expect(html).not.toContain("<script>alert");
      expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co");
    });

    it("answers 404 with the invalid page for an email that is gone, and the same page as a bad link", async () => {
      const gone = makeFakes({ target: null });
      const goneResponse = await request(gone, "GET", `/unsubscribe/${await tokenFor()}`);
      const bad = makeFakes();
      const badResponse = await request(bad, "GET", "/unsubscribe/msg_example123.AAAA");
      expect(goneResponse.status).toBe(404);
      expect(badResponse.status).toBe(404);
      expect(await goneResponse.text()).toBe(await badResponse.text());
    });

    it("does not look in the database for a bad link", async () => {
      const fakes = makeFakes();
      await request(fakes, "GET", "/unsubscribe/not-a-token");
      expect(fakes.found).toEqual([]);
    });

    it("accepts a link signed with an old secret (D-026)", async () => {
      const fakes = makeFakes({ previousSecrets: [oldSecret] });
      const response = await request(
        fakes,
        "GET",
        `/unsubscribe/${await tokenFor(MESSAGE_ID, oldSecret)}`,
      );
      expect(response.status).toBe(200);
      expect(fakes.found).toEqual([MESSAGE_ID]);
    });

    it("refuses a link signed with a secret that is not in the list", async () => {
      const fakes = makeFakes();
      const response = await request(
        fakes,
        "GET",
        `/unsubscribe/${await tokenFor(MESSAGE_ID, oldSecret)}`,
      );
      expect(response.status).toBe(404);
      expect(fakes.found).toEqual([]);
    });

    it("refuses a signature that was made for another email", async () => {
      const fakes = makeFakes();
      const token = await tokenFor("msg_other");
      const signature = token.slice(token.indexOf(".") + 1);
      const response = await request(fakes, "GET", `/unsubscribe/${MESSAGE_ID}.${signature}`);
      expect(response.status).toBe(404);
      expect(fakes.found).toEqual([]);
    });

    it("answers a HEAD request like a GET, with no body and no change", async () => {
      const fakes = makeFakes();
      const response = await request(fakes, "HEAD", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
      expect(fakes.unsubscribed).toEqual([]);
    });
  });

  describe("POST (the button, or a mail program's one-click)", () => {
    it("unsubscribes and shows the done page", async () => {
      const fakes = makeFakes();
      const response = await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("<h1>You are unsubscribed</h1>");
      expect(html).toContain("Example Shop");
      expect(html).not.toContain(ADDRESS);
      expect(fakes.unsubscribed).toEqual([MESSAGE_ID]);
    });

    it("escapes a sender name that holds markup on the done page too", async () => {
      const fakes = makeFakes({ result: { ok: true, sender: '<b onclick="x">Shop</b> & Co' } });
      const html = await (await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`)).text();
      expect(html).not.toContain("<b onclick");
      expect(html).toContain("&lt;b onclick=&quot;x&quot;&gt;Shop&lt;/b&gt; &amp; Co");
    });

    it("works for the one-click body a mail program sends (RFC 8058)", async () => {
      const fakes = makeFakes();
      const response = await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`, {
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      });
      expect(response.status).toBe(200);
      expect(fakes.unsubscribed).toEqual([MESSAGE_ID]);
    });

    it("works with no body at all", async () => {
      const fakes = makeFakes();
      const response = await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(200);
      expect(fakes.unsubscribed).toEqual([MESSAGE_ID]);
    });

    it("works when the page's own button sends an empty form", async () => {
      const fakes = makeFakes();
      const response = await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`, {
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "",
      });
      expect(response.status).toBe(200);
    });

    it("answers 404 and does nothing for a bad link", async () => {
      const fakes = makeFakes();
      const response = await request(fakes, "POST", "/unsubscribe/msg_example123.AAAA");
      expect(response.status).toBe(404);
      expect(fakes.unsubscribed).toEqual([]);
    });

    it("does nothing for a link signed with a secret that is not in the list", async () => {
      const fakes = makeFakes();
      const response = await request(
        fakes,
        "POST",
        `/unsubscribe/${await tokenFor(MESSAGE_ID, oldSecret)}`,
      );
      expect(response.status).toBe(404);
      expect(fakes.unsubscribed).toEqual([]);
    });

    it("answers 404 with the invalid page when the email is gone", async () => {
      const fakes = makeFakes({
        result: {
          ok: false,
          error: { code: "message_not_found", message: "No such email.", field: "messageId" },
        },
      });
      const response = await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("This link does not work");
    });

    it("answers 500 with a plain page for any other failure, and logs only the code", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const fakes = makeFakes({
        result: {
          ok: false,
          error: { code: "invalid_email", message: `Bad address ${ADDRESS}.`, field: "email" },
        },
      });
      const response = await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(500);
      const html = await response.text();
      expect(html).toContain("You did not unsubscribe yet");
      expect(html).not.toContain(ADDRESS);
      expect(log).toHaveBeenCalledTimes(1);
      const line = String(log.mock.calls[0]?.[0]);
      expect(JSON.parse(line)).toEqual({ event: "unsubscribe_failed", code: "invalid_email" });
      expect(line).not.toContain(ADDRESS);
    });
  });

  describe("an error we did not plan for", () => {
    it("answers 500 with a plain page and logs no text from the error", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const fakes = makeFakes();
      fakes.deps.unsubscribe = async () => {
        throw new Error(`database said no for ${ADDRESS}`);
      };
      const response = await request(fakes, "POST", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain(ADDRESS);
      const line = String(log.mock.calls[0]?.[0]);
      expect(JSON.parse(line)).toEqual({ event: "unsubscribe_error", name: "Error" });
      expect(line).not.toContain(ADDRESS);
    });

    it("answers 500 for an error on GET too", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const fakes = makeFakes();
      fakes.deps.find = async () => {
        throw new Error("boom");
      };
      const response = await request(fakes, "GET", `/unsubscribe/${await tokenFor()}`);
      expect(response.status).toBe(500);
    });
  });

  describe("other methods and paths", () => {
    it.each(["PUT", "DELETE", "PATCH"])(
      "answers 405 for %s and says which methods work",
      async (method) => {
        const fakes = makeFakes();
        const response = await request(fakes, method, `/unsubscribe/${await tokenFor()}`);
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, HEAD, POST");
        expect(fakes.unsubscribed).toEqual([]);
      },
    );

    it("answers 404 with the invalid page for any other path", async () => {
      const fakes = makeFakes();
      for (const path of ["/", "/unsubscribe", "/unsubscribe/", "/other"]) {
        const response = await request(fakes, "GET", path);
        expect(response.status).toBe(404);
        expect(await response.text()).toContain("This link does not work");
      }
      expect(fakes.found).toEqual([]);
    });
  });

  describe("headers on every answer", () => {
    it.each([
      ["GET ok", "GET", async () => `/unsubscribe/${await tokenFor()}`],
      ["POST ok", "POST", async () => `/unsubscribe/${await tokenFor()}`],
      ["bad link", "GET", async () => "/unsubscribe/bad"],
      ["not found", "GET", async () => "/nothing"],
      ["wrong method", "PUT", async () => `/unsubscribe/${await tokenFor()}`],
    ])("keeps the page private and locked down: %s", async (_name, method, path) => {
      const fakes = makeFakes();
      const response = await request(fakes, method, await path());
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
      const csp = response.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("form-action 'self'");
    });

    it("loads nothing from another host and runs no script", async () => {
      const fakes = makeFakes();
      const html = await (await request(fakes, "GET", `/unsubscribe/${await tokenFor()}`)).text();
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/https?:\/\//i);
      expect(html).not.toMatch(/<link|<img|@import|url\(/i);
    });

    it("tells search engines not to keep the page", async () => {
      const fakes = makeFakes();
      const html = await (await request(fakes, "GET", `/unsubscribe/${await tokenFor()}`)).text();
      expect(html).toContain('<meta name="robots" content="noindex">');
    });
  });
});
