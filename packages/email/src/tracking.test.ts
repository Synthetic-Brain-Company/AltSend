import { describe, expect, it } from "vitest";
import { buildRawMime } from "./mime.js";
import {
  addTracking,
  buildClickLink,
  buildOpenLink,
  MAX_TRACKED_URL_LENGTH,
  readClickToken,
  readOpenToken,
  trackableUrl,
} from "./tracking.js";
import {
  buildUnsubscribeLink,
  readUnsubscribeToken,
  type UnsubscribeConfig,
} from "./unsubscribe.js";

const config: UnsubscribeConfig = {
  baseUrl: "https://links.example.com",
  secret: "a-secret-with-at-least-32-characters-1",
};
const MESSAGE = "msg_abcdefghijklmnopqrstuvwx";
const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);

describe("the open link", () => {
  it("is on the tracking host and holds the message ID, and no address", async () => {
    const link = await buildOpenLink(config, MESSAGE);
    expect(link.startsWith(`https://links.example.com/t/o/${MESSAGE}.`)).toBe(true);
    expect(link).not.toContain("@");
  });

  it("is the same for the same message, and different for another message", async () => {
    expect(await buildOpenLink(config, MESSAGE)).toBe(await buildOpenLink(config, MESSAGE));
    expect(await buildOpenLink(config, MESSAGE)).not.toBe(await buildOpenLink(config, "msg_other"));
  });

  it("reads back to the message ID", async () => {
    expect(await readOpenToken(config, tokenOf(await buildOpenLink(config, MESSAGE)))).toBe(
      MESSAGE,
    );
  });

  it("keeps a path in the base URL", async () => {
    const link = await buildOpenLink({ ...config, baseUrl: "https://example.com/links/" }, MESSAGE);
    expect(link.startsWith(`https://example.com/links/t/o/${MESSAGE}.`)).toBe(true);
  });

  it.each([
    ["a changed message ID", (t: string) => `msg_other${t.slice(t.indexOf("."))}`],
    ["a changed signature", (t: string) => `${t.slice(0, -2)}AA`],
    ["no signature", (t: string) => t.slice(0, t.indexOf("."))],
    ["an empty signature", (t: string) => `${t.slice(0, t.indexOf("."))}.`],
    ["an extra part", (t: string) => `${t}.extra`],
    ["a signature with a bad character", (t: string) => `${t.slice(0, -1)}!`],
    ["nothing", () => ""],
  ])("refuses %s", async (_name, change) => {
    const token = tokenOf(await buildOpenLink(config, MESSAGE));
    expect(await readOpenToken(config, change(token))).toBeNull();
  });

  it("is refused by another secret, and read with an old secret", async () => {
    const token = tokenOf(await buildOpenLink(config, MESSAGE));
    const other = { secret: "another-secret-with-at-least-32-chars-2" };
    expect(await readOpenToken(other, token)).toBeNull();
    expect(await readOpenToken({ ...other, previousSecrets: [config.secret] }, token)).toBe(
      MESSAGE,
    );
  });

  it("is never made by an old secret", async () => {
    const link = await buildOpenLink(
      { ...config, previousSecrets: ["an-old-secret-with-at-least-32-chars-3"] },
      MESSAGE,
    );
    expect(await readOpenToken({ secret: config.secret }, tokenOf(link))).toBe(MESSAGE);
  });

  it("is not an unsubscribe link, and an unsubscribe link is not an open link", async () => {
    const open = tokenOf(await buildOpenLink(config, MESSAGE));
    const unsubscribe = tokenOf(await buildUnsubscribeLink(config, MESSAGE));
    expect(await readUnsubscribeToken(config, open)).toBeNull();
    expect(await readOpenToken(config, unsubscribe)).toBeNull();
  });

  it("refuses a short secret, a bad base URL and a bad message ID", async () => {
    await expect(buildOpenLink({ ...config, secret: "short" }, MESSAGE)).rejects.toThrow();
    await expect(
      buildOpenLink({ ...config, baseUrl: "http://links.example.com" }, MESSAGE),
    ).rejects.toThrow();
    await expect(buildOpenLink({ ...config, baseUrl: "not a url" }, MESSAGE)).rejects.toThrow();
    await expect(buildOpenLink(config, "msg bad")).rejects.toThrow();
  });
});

describe("the click link", () => {
  const ADDRESS = "https://shop.example.org/offer?a=1&b=2#top";

  it("holds the message and the address, and reads back to them", async () => {
    const link = await buildClickLink(config, MESSAGE, ADDRESS);
    expect(link?.startsWith(`https://links.example.com/t/c/${MESSAGE}.`)).toBe(true);
    const target = await readClickToken(config, tokenOf(link ?? ""));
    expect(target).toMatchObject({ messageId: MESSAGE, url: ADDRESS });
    expect(target?.linkKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it("gives another link key to another address", async () => {
    const one = await readClickToken(
      config,
      tokenOf((await buildClickLink(config, MESSAGE, "https://a.example.org/")) ?? ""),
    );
    const two = await readClickToken(
      config,
      tokenOf((await buildClickLink(config, MESSAGE, "https://b.example.org/")) ?? ""),
    );
    expect(one?.linkKey).not.toBe(two?.linkKey);
    expect(one?.linkKey).toBe(
      (
        await readClickToken(
          config,
          tokenOf((await buildClickLink(config, MESSAGE, "https://a.example.org/")) ?? ""),
        )
      )?.linkKey,
    );
  });

  it("refuses to make a link for an address that cannot be tracked", async () => {
    for (const address of [
      "javascript:alert(1)",
      "mailto:a@example.org",
      "/relative",
      "",
      "ftp://example.org/",
    ]) {
      expect(await buildClickLink(config, MESSAGE, address)).toBeNull();
    }
  });

  it("cannot be turned into a link to another address (no open redirect)", async () => {
    const token = tokenOf(
      (await buildClickLink(config, MESSAGE, "https://shop.example.org/")) ?? "",
    );
    const [id, , signature] = token.split(".");
    const evil = btoa("https://evil.example.net/").replace(/=+$/, "");
    expect(await readClickToken(config, `${id}.${evil}.${signature}`)).toBeNull();
    // A good signature for another message does not fit this one.
    const other = tokenOf(
      (await buildClickLink(config, "msg_other", "https://shop.example.org/")) ?? "",
    );
    expect(
      await readClickToken(config, `${id}.${other.split(".")[1]}.${other.split(".")[2]}`),
    ).toBeNull();
  });

  it.each([
    ["a changed message ID", (t: string) => `msg_other${t.slice(t.indexOf("."))}`],
    ["a changed signature", (t: string) => `${t.slice(0, -2)}AA`],
    ["no signature", (t: string) => t.split(".").slice(0, 2).join(".")],
    ["a missing address", (t: string) => `${t.split(".")[0]}..${t.split(".")[2]}`],
    ["an extra part", (t: string) => `${t}.extra`],
    ["nothing", () => ""],
  ])("refuses %s", async (_name, change) => {
    const token = tokenOf((await buildClickLink(config, MESSAGE, ADDRESS)) ?? "");
    expect(await readClickToken(config, change(token))).toBeNull();
  });

  it("is refused by another secret and read with an old secret", async () => {
    const token = tokenOf((await buildClickLink(config, MESSAGE, ADDRESS)) ?? "");
    const other = { secret: "another-secret-with-at-least-32-chars-2" };
    expect(await readClickToken(other, token)).toBeNull();
    expect((await readClickToken({ ...other, previousSecrets: [config.secret] }, token))?.url).toBe(
      ADDRESS,
    );
  });

  it("is not an open link, and an open link is not a click link", async () => {
    const click = tokenOf((await buildClickLink(config, MESSAGE, ADDRESS)) ?? "");
    const open = tokenOf(await buildOpenLink(config, MESSAGE));
    expect(await readOpenToken(config, click)).toBeNull();
    expect(await readClickToken(config, open)).toBeNull();
  });
});

describe("trackableUrl", () => {
  it.each([
    ["https://example.org/", "https://example.org/"],
    ["http://example.org/a?b=1", "http://example.org/a?b=1"],
    ["HTTPS://EXAMPLE.ORG", "https://example.org/"],
  ])("gives the normal form of %s", (value, expected) => {
    expect(trackableUrl(value)).toBe(expected);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///etc/passwd",
    "mailto:a@example.org",
    "https://user:pass@example.org/",
    "https://user@example.org/",
    "https://example.org/a b",
    "https://example.org/\nBcc: x",
    "https://example.org/\u0000",
    "//example.org/",
    "example.org",
    "",
    `https://example.org/${"a".repeat(MAX_TRACKED_URL_LENGTH)}`,
  ])("refuses %j", (value) => {
    expect(trackableUrl(value)).toBeNull();
  });

  it("takes an address of exactly the longest length", () => {
    const base = "https://example.org/";
    expect(trackableUrl(base + "a".repeat(MAX_TRACKED_URL_LENGTH - base.length))).not.toBeNull();
    expect(trackableUrl(base + "a".repeat(MAX_TRACKED_URL_LENGTH - base.length + 1))).toBeNull();
  });
});

describe("addTracking", () => {
  const track = (html: string) => addTracking(config, MESSAGE, html);
  const hrefs = (html: string) =>
    [...html.matchAll(/href=["']([^"']*)["']/gi)].map((m) => m[1] ?? "");

  it("wraps each http and https link, and adds the picture before the end of the body", async () => {
    const html = await track(
      '<html><body><a href="https://shop.example.org/a">A</a> <a href="http://shop.example.org/b">B</a></body></html>',
    );
    const [first, second] = hrefs(html);
    expect(first).toMatch(/^https:\/\/links\.example\.com\/t\/c\//);
    expect(second).toMatch(/^https:\/\/links\.example\.com\/t\/c\//);
    expect((await readClickToken(config, tokenOf(first ?? "")))?.url).toBe(
      "https://shop.example.org/a",
    );
    expect((await readClickToken(config, tokenOf(second ?? "")))?.url).toBe(
      "http://shop.example.org/b",
    );
    expect(html).toMatch(
      /<img src="https:\/\/links\.example\.com\/t\/o\/[^"]+" width="1" height="1" alt="" style="display:none"><\/body><\/html>$/,
    );
  });

  it("reads &amp; in an address as &, so the person reaches the right page", async () => {
    const html = await track('<p><a href="https://shop.example.org/a?x=1&amp;y=2">A</a></p>');
    const [link] = hrefs(html);
    expect((await readClickToken(config, tokenOf(link ?? "")))?.url).toBe(
      "https://shop.example.org/a?x=1&y=2",
    );
  });

  it("handles single quotes, upper case tags and other attributes", async () => {
    const html = await track(
      "<A CLASS='x' HREF='https://shop.example.org/a' target='_blank'>A</A>",
    );
    expect(hrefs(html)[0]).toMatch(/\/t\/c\//);
    expect(html).toContain("target='_blank'");
    expect(html).toContain("CLASS='x'");
  });

  it("leaves other links alone", async () => {
    const html = await track(
      '<a href="mailto:a@example.org">m</a><a href="#top">t</a><a href="tel:+100">p</a><a href="javascript:void(0)">j</a><a href="/relative">r</a><a href="https://x.example.org/&nbsp;">e</a>',
    );
    expect(hrefs(html).slice(0, 6)).toEqual([
      "mailto:a@example.org",
      "#top",
      "tel:+100",
      "javascript:void(0)",
      "/relative",
      "https://x.example.org/&nbsp;",
    ]);
  });

  it("does not wrap a link to our own tracking host again", async () => {
    const unsubscribe = await buildUnsubscribeLink(config, MESSAGE);
    const html = await track(`<a href="${unsubscribe}">u</a>`);
    expect(hrefs(html)[0]).toBe(unsubscribe);
  });

  it("adds only the picture to a body with no links, and puts it at the end without a body tag", async () => {
    const html = await track("<p>Hello</p>");
    expect(html.startsWith("<p>Hello</p><img ")).toBe(true);
    expect(hrefs(html)).toEqual([]);
  });

  it("puts the picture before the last closing body tag", async () => {
    const html = await track("<body>a</body><!-- </body> --></html>");
    expect(html.indexOf("<img ")).toBeGreaterThan(html.indexOf("a</body>") - 1);
  });

  it("is the same for the same email", async () => {
    const source = '<a href="https://shop.example.org/a">A</a>';
    expect(await track(source)).toBe(await track(source));
  });

  it("never lets the unsubscribe footer be wrapped: the builder adds it after tracking", async () => {
    const tracked = await track('<p><a href="https://shop.example.org/a">A</a></p>');
    const built = buildRawMime({
      messageId: MESSAGE,
      stream: "marketing",
      from: "hello@verified.example.com",
      to: "reader@example.org",
      subject: "Hi",
      html: tracked,
      date: new Date("2026-12-22T05:07:04Z"),
      unsubscribe: { url: "https://links.example.com/unsubscribe/abc.def" },
    });
    if (!built.ok) throw new Error("The email should build.");
    const body = built.mime.split("\r\n\r\n")[1] ?? "";
    const decoded = atob(body.replaceAll("\r\n", ""));
    expect(decoded).toContain('href="https://links.example.com/unsubscribe/abc.def"');
    expect(decoded).toContain("/t/c/");
    expect(decoded).toContain("/t/o/");
  });
});

// Signs the way that `tracking.ts` does, so that a test can make a token that our own builder never
// would: one that is correctly signed but for something we do not allow. It stands for a bug in a
// future version, or an old link, and the reader must still refuse it.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const b64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
async function signText(text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(config.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))));
}
// The same bytes, spelled in another way: the last character differs in bits that are not used.
function otherSpelling(text: string): string {
  const last = ALPHABET.indexOf(text.slice(-1));
  return text.slice(0, -1) + ALPHABET[last ^ 1];
}
const signedClick = async (messageId: string, address: string) => {
  const encoded = b64(new TextEncoder().encode(address));
  return `${messageId}.${encoded}.${await signText(`click:${messageId}.${encoded}`)}`;
};

describe("a token that is signed but is not in the form that we write", () => {
  it("reads a token that our own signer made, so the helper above is right", async () => {
    const token = await signedClick(MESSAGE, "https://shop.example.org/offer");
    expect(await readClickToken(config, token)).toMatchObject({
      url: "https://shop.example.org/offer",
    });
  });

  it.each([
    ["an address with capital letters in the host", "HTTPS://SHOP.EXAMPLE.ORG/offer"],
    ["an address with no path", "https://shop.example.org"],
    ["an address that is not http or https", "javascript:alert(1)"],
    ["an address with a login", "https://user:pass@shop.example.org/"],
    ["an address with a space", "https://shop.example.org/a b"],
    ["an address that is only text", "not an address"],
  ])("refuses %s, even with a good signature", async (_name, address) => {
    expect(await readClickToken(config, await signedClick(MESSAGE, address))).toBeNull();
  });

  it("refuses an address that is not text in UTF-8, even with a good signature", async () => {
    const encoded = b64(Uint8Array.from([0x68, 0x74, 0x74, 0x70, 0x73, 0x3a, 0x2f, 0x2f, 0xff]));
    const token = `${MESSAGE}.${encoded}.${await signText(`click:${MESSAGE}.${encoded}`)}`;
    expect(await readClickToken(config, token)).toBeNull();
  });

  it("gives one spelling to a signature: another spelling of the same bytes is refused", async () => {
    const open = tokenOf(await buildOpenLink(config, MESSAGE));
    expect(await readOpenToken(config, open)).toBe(MESSAGE);
    expect(await readOpenToken(config, otherSpelling(open))).toBeNull();
    const click = tokenOf(
      (await buildClickLink(config, MESSAGE, "https://shop.example.org/a")) ?? "",
    );
    expect(await readClickToken(config, otherSpelling(click))).toBeNull();
  });

  it("gives one spelling to the address: another spelling of the same bytes is refused", async () => {
    // 31 bytes: the last character of the text holds bits that no byte uses.
    const address = "https://shop.example.org/offers";
    expect(new TextEncoder().encode(address)).toHaveLength(31);
    const encoded = b64(new TextEncoder().encode(address));
    const other = otherSpelling(encoded);
    expect(
      new TextDecoder().decode(
        Uint8Array.from(
          atob(
            `${other.replace(/-/g, "+").replace(/_/g, "/")}${"=".repeat((4 - (other.length % 4)) % 4)}`,
          ),
          (c) => c.charCodeAt(0),
        ),
      ),
    ).toBe(address);
    // The bytes are the same, and the signature is good for this spelling.
    const token = `${MESSAGE}.${other}.${await signText(`click:${MESSAGE}.${other}`)}`;
    expect(await readClickToken(config, token)).toBeNull();
  });
});

describe("the message ID in a link", () => {
  it("can be 64 characters, and not 65", async () => {
    const long = `msg_${"a".repeat(60)}`;
    expect(long).toHaveLength(64);
    expect(await buildOpenLink(config, long)).toContain(`/t/o/${long}.`);
    await expect(buildOpenLink(config, `${long}a`)).rejects.toThrow();
    await expect(buildClickLink(config, `${long}a`, "https://shop.example.org/")).rejects.toThrow();
  });

  it("cannot hold a dot, a dash or a space, because the dot splits the link", async () => {
    for (const id of ["msg.example", "msg-example", "msg example", ""]) {
      await expect(buildOpenLink(config, id)).rejects.toThrow();
      await expect(buildClickLink(config, id, "https://shop.example.org/")).rejects.toThrow();
    }
  });

  it("is refused when it is read from a token with a long ID, even with a good signature", async () => {
    const long = `msg_${"a".repeat(61)}`;
    const signature = await signText(`open:${long}`);
    expect(await readOpenToken(config, `${long}.${signature}`)).toBeNull();
    expect(
      await readClickToken(config, await signedClick(long, "https://shop.example.org/")),
    ).toBeNull();
  });
});

describe("addTracking and a body with two closing body tags", () => {
  it("puts the picture before the last one, as the footer does", async () => {
    const html = await addTracking(config, MESSAGE, "<body>a</body>b</body>");
    expect(html).toMatch(/^<body>a<\/body>b<img [^>]+><\/body>$/);
  });
});
