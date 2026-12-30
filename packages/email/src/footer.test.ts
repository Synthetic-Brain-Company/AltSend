import { describe, expect, it } from "vitest";
import { addToHtml, addToText, previewFooter, unsubscribeFooter } from "./footer.js";
import { buildRawMime } from "./mime.js";

// The visible unsubscribe footer (D-120). It has no I/O.

const URL = "https://links.example.com/unsubscribe/msg_abc.signature";

const decode = (part: string): string =>
  Buffer.from((part.split("\r\n\r\n")[1] ?? "").replace(/\s+/g, ""), "base64").toString("utf8");

function build(options: { text?: string; html?: string; stream?: "marketing" | "transactional" }) {
  const stream = options.stream ?? "marketing";
  const result = buildRawMime({
    messageId: "msg_abc",
    stream,
    from: "news@example.com",
    to: "reader@example.org",
    subject: "News",
    ...(options.text === undefined ? {} : { text: options.text }),
    ...(options.html === undefined ? {} : { html: options.html }),
    date: new Date("2026-12-29T12:00:00Z"),
    ...(stream === "marketing" ? { unsubscribe: { url: URL } } : {}),
  });
  if (!result.ok) throw new Error("The email was not built.");
  return result.mime;
}

describe("unsubscribeFooter", () => {
  it("has a line about why the person gets the email, and the link", () => {
    const footer = unsubscribeFooter(URL);
    expect(footer.text).toBe(
      `--\nYou get this email because you agreed to hear from the sender.\nUnsubscribe: ${URL}\n`,
    );
    expect(footer.html).toContain(`<a href="${URL}">Unsubscribe</a>`);
    expect(footer.html).toContain("You get this email because you agreed to hear from the sender.");
  });

  it("escapes the link in HTML, so it cannot close the attribute or add a tag", () => {
    const footer = unsubscribeFooter('https://example.com/u?a=1&b="><script>x</script>');
    expect(footer.html).not.toContain("<script>");
    expect(footer.html).toContain("&amp;b=&quot;&gt;&lt;script&gt;");
  });

  it("uses a grey that reads on white (4.5 to 1 or more)", () => {
    // #666666 on white is 5.74 to 1.
    expect(unsubscribeFooter(URL).html).toContain("color:#666666");
  });

  it("is the same every time", () => {
    expect(unsubscribeFooter(URL)).toEqual(unsubscribeFooter(URL));
  });
});

describe("addToText", () => {
  it("adds a blank line, then the footer", () => {
    expect(addToText("Hello.", unsubscribeFooter(URL))).toBe(
      `Hello.\n\n--\nYou get this email because you agreed to hear from the sender.\nUnsubscribe: ${URL}\n`,
    );
  });

  it("does not stack blank lines when the words end with them", () => {
    expect(addToText("Hello.\n\n\n", unsubscribeFooter(URL))).toBe(
      addToText("Hello.", unsubscribeFooter(URL)),
    );
  });
});

describe("addToHtml", () => {
  const footer = unsubscribeFooter(URL);

  it("puts the footer before the closing body tag", () => {
    const html = addToHtml("<html><body><p>Hi</p></body></html>", footer);
    expect(html).toBe(`<html><body><p>Hi</p>${footer.html}</body></html>`);
  });

  it("finds the closing tag whatever its case and spacing", () => {
    expect(addToHtml("<BODY><p>Hi</p></BODY >", footer)).toBe(
      `<BODY><p>Hi</p>${footer.html}</BODY >`,
    );
  });

  it("uses the last closing body tag when the words hold another one", () => {
    expect(addToHtml("<p>a &lt;/body&gt;</p><body>x</body><!-- </body> --></body>", footer)).toBe(
      `<p>a &lt;/body&gt;</p><body>x</body><!-- </body> -->${footer.html}</body>`,
    );
  });

  it("adds the footer at the end when there is no body tag", () => {
    expect(addToHtml("<p>Hi</p>", footer)).toBe(`<p>Hi</p>${footer.html}`);
  });
});

describe("previewFooter", () => {
  it("shows a placeholder where each email has its own link", () => {
    const footer = previewFooter();
    expect(footer.text).toContain("Unsubscribe: [unsubscribe link]");
    expect(footer.html).toContain('<a href="[unsubscribe link]">Unsubscribe</a>');
    expect(footer.text).not.toContain("https://");
  });
});

describe("a marketing email from buildRawMime", () => {
  it("has the footer in a text-only email", () => {
    const mime = build({ text: "Hello." });
    expect(decode(mime)).toBe(addToText("Hello.", unsubscribeFooter(URL)));
    expect(mime).toContain(`List-Unsubscribe: <${URL}>`);
  });

  it("has the footer in an HTML-only email", () => {
    const mime = build({ html: "<p>Hello.</p>" });
    expect(decode(mime)).toBe(addToHtml("<p>Hello.</p>", unsubscribeFooter(URL)));
  });

  it("has the footer in both parts of an email with both", () => {
    const mime = build({ text: "Hello.", html: "<p>Hello.</p>" });
    const parts = mime.split(/--=_altsend_msg_abc(?:--)?\r\n/).slice(1);
    expect(decode(parts[0] ?? "")).toBe(addToText("Hello.", unsubscribeFooter(URL)));
    expect(decode(parts[1] ?? "")).toBe(addToHtml("<p>Hello.</p>", unsubscribeFooter(URL)));
  });

  it("builds the same email every time, so a retry sends the same words", () => {
    expect(build({ text: "Hello.", html: "<p>Hello.</p>" })).toBe(
      build({ text: "Hello.", html: "<p>Hello.</p>" }),
    );
  });

  it("does not add the footer to a transactional email", () => {
    const mime = build({ stream: "transactional", text: "Your receipt." });
    expect(decode(mime)).toBe("Your receipt.");
    expect(mime).not.toContain("List-Unsubscribe");
  });

  it("does not put the link in the words of a part that is empty", () => {
    const mime = build({ text: "Hello.", html: "" });
    expect(mime).not.toContain("multipart/alternative");
    expect(decode(mime)).toContain("Unsubscribe:");
  });
});
