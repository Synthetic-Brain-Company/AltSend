import { describe, expect, it } from "vitest";
import { buildRawMime, type MimeInput } from "./mime.js";

const base: MimeInput = {
  messageId: "msg_example123",
  stream: "transactional",
  from: "hello@verified.example.com",
  to: "reader@example.org",
  subject: "Your receipt",
  text: "Thanks for your order.",
  date: new Date("2026-12-22T05:07:04Z"),
};

function build(overrides: Partial<MimeInput> = {}): string {
  const result = buildRawMime({ ...base, ...overrides });
  if (!result.ok) throw new Error(`Expected a built email, got ${result.error.code}.`);
  return result.mime;
}

function failure(overrides: Partial<MimeInput>) {
  const result = buildRawMime({ ...base, ...overrides });
  if (result.ok) throw new Error("Expected an error, but the email was built.");
  return result.error;
}

// Splits one email into its header block and the rest.
function split(mime: string): { headers: string; body: string } {
  const at = mime.indexOf("\r\n\r\n");
  return { headers: mime.slice(0, at), body: mime.slice(at + 4) };
}

// Joins folded header lines, so a header is one string.
function headerMap(headers: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of headers.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    map.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return map;
}

function decodeBase64(text: string): string {
  return Buffer.from(text.replace(/\r\n/g, ""), "base64").toString("utf-8");
}

function decodeWords(value: string): string {
  return value
    .split(" ")
    .map((word) => {
      const match = /^=\?UTF-8\?B\?(.+)\?=$/.exec(word);
      return match?.[1] === undefined ? word : Buffer.from(match[1], "base64").toString("utf-8");
    })
    .join("");
}

describe("buildRawMime", () => {
  it("builds a text email with the headers SES needs", () => {
    const { headers, body } = split(build());
    const map = headerMap(headers);
    expect(map.get("from")).toBe("hello@verified.example.com");
    expect(map.get("to")).toBe("reader@example.org");
    expect(map.get("subject")).toBe("Your receipt");
    expect(map.get("message-id")).toBe("<msg_example123@verified.example.com>");
    expect(map.get("mime-version")).toBe("1.0");
    expect(map.get("date")).toBe("Tue, 22 Dec 2026 05:07:04 +0000");
    expect(map.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(map.get("content-transfer-encoding")).toBe("base64");
    expect(decodeBase64(body)).toBe("Thanks for your order.");
  });

  it("adds a Reply-To header only when a reply-to is given (D-134)", () => {
    const plain = headerMap(split(build()).headers);
    expect(plain.has("reply-to")).toBe(false);
    const withReply = headerMap(split(build({ replyTo: "help@example.com" })).headers);
    expect(withReply.get("reply-to")).toBe("help@example.com");
    // The reply-to does not change who the email is from or to.
    expect(withReply.get("from")).toBe(plain.get("from"));
    expect(withReply.get("to")).toBe(plain.get("to"));
  });

  it.each([
    "not-an-address",
    "a@example.com\r\nBcc: x@example.org",
    "Name <a@example.com>",
    "a@example.com, b@example.com",
    "",
  ])("refuses a reply-to that is not one plain address: %j", (replyTo) => {
    expect(failure({ replyTo })).toMatchObject({ code: "invalid_email", field: "replyTo" });
  });

  it("uses CRLF for every line break and never a bare LF", () => {
    const mime = build({ html: "<p>Thanks</p>" });
    expect(mime.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("builds an HTML-only email", () => {
    const { headers, body } = split(build({ text: undefined, html: "<p>Hi</p>" }));
    expect(headerMap(headers).get("content-type")).toBe("text/html; charset=utf-8");
    expect(decodeBase64(body)).toBe("<p>Hi</p>");
  });

  it("builds multipart/alternative with the text part first", () => {
    const mime = build({ html: "<p>Thanks for your order.</p>" });
    const { headers, body } = split(mime);
    const contentType = headerMap(headers).get("content-type") ?? "";
    expect(contentType).toBe('multipart/alternative; boundary="=_altsend_msg_example123"');
    const boundary = "--=_altsend_msg_example123";
    expect(body.split(boundary)).toHaveLength(4);
    expect(body.trimEnd().endsWith(`${boundary}--`)).toBe(true);
    expect(body.indexOf("text/plain")).toBeLessThan(body.indexOf("text/html"));
  });

  it("keeps the same input giving the same email", () => {
    expect(build({ html: "<p>Hi</p>" })).toBe(build({ html: "<p>Hi</p>" }));
  });

  it("keeps every body line to 76 characters", () => {
    const mime = build({ text: "A long line of text. ".repeat(200) });
    const lines = split(mime).body.split("\r\n");
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(76);
    expect(decodeBase64(split(mime).body)).toBe("A long line of text. ".repeat(200));
  });

  it("keeps non-English text in the body whole", () => {
    const text = "Danke für deine Bestellung. 注文ありがとうございます 🎉";
    expect(decodeBase64(split(build({ text })).body)).toBe(text);
  });

  describe("subject", () => {
    it("encodes a non-English subject so it decodes back", () => {
      const subject = "Ihre Rechnung für Dezember — 請求書 🎉";
      const map = headerMap(split(build({ subject })).headers);
      const value = map.get("subject") ?? "";
      expect(value).toContain("=?UTF-8?B?");
      expect(decodeWords(value)).toBe(subject);
    });

    it("folds a long subject so no line passes 78 characters, and it decodes back", () => {
      const subject = `Café ${"très long sujet ".repeat(20)}`;
      const { headers } = split(build({ subject }));
      for (const line of headers.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
      expect(decodeWords(headerMap(headers).get("subject") ?? "")).toBe(subject);
    });

    it("never cuts a character in two at the end of a word", () => {
      // Each emoji is 4 bytes. A cut in the wrong place would break the decoded text.
      const subject = "🎉".repeat(40);
      expect(decodeWords(headerMap(split(build({ subject })).headers).get("subject") ?? "")).toBe(
        subject,
      );
    });

    it("refuses a line break, so text cannot add its own headers", () => {
      expect(failure({ subject: "Hello\r\nBcc: someone@example.net" })).toMatchObject({
        code: "invalid_subject",
        field: "subject",
      });
      expect(failure({ subject: "Hello\nBcc: someone@example.net" }).code).toBe("invalid_subject");
    });
  });

  describe("from name", () => {
    const address = "hello@verified.example.com";
    const fromHeader = (overrides: Partial<MimeInput>) =>
      headerMap(split(build(overrides)).headers).get("from") ?? "";

    // Reads a From header the way a mail client does: gives back the name and the address.
    function readFrom(value: string): { name: string; address: string } {
      const match = /^(.*) <([^<>]+)>$/.exec(value);
      if (!match?.[1] || !match[2]) throw new Error(`Not a name and address: ${value}`);
      const name = match[1];
      if (name.startsWith('"')) {
        return { name: name.slice(1, -1).replace(/\\(.)/g, "$1"), address: match[2] };
      }
      return { name: decodeWords(name), address: match[2] };
    }

    it("writes plain words as they are", () => {
      expect(fromHeader({ fromName: "Example Shop" })).toBe(`Example Shop <${address}>`);
    });

    it("writes no name when it is empty or only spaces", () => {
      for (const fromName of [undefined, "", "   "]) {
        expect(fromHeader({ fromName })).toBe(address);
      }
    });

    it("trims spaces around the name", () => {
      expect(fromHeader({ fromName: "  Example Shop  " })).toBe(`Example Shop <${address}>`);
    });

    it("puts a name with a comma, a dot or other special character in quotes", () => {
      expect(fromHeader({ fromName: "Shop, Inc." })).toBe(`"Shop, Inc." <${address}>`);
      expect(fromHeader({ fromName: "Two  spaces" })).toBe(`"Two  spaces" <${address}>`);
    });

    it("escapes a quote and a backslash, and the name reads back the same", () => {
      const fromName = 'Say "hi" \\ there';
      const value = fromHeader({ fromName });
      expect(value).toBe(`"Say \\"hi\\" \\\\ there" <${address}>`);
      expect(readFrom(value)).toEqual({ name: fromName, address });
    });

    it("keeps @, < and > inside the name, so the real address stays the last one", () => {
      const fromName = "Shop @ Home <Sales>";
      const value = fromHeader({ fromName });
      expect(value).toBe(`"Shop @ Home <Sales>" <${address}>`);
      expect(readFrom(value)).toEqual({ name: fromName, address });
    });

    it("encodes a non-English name so it reads back, with the address on its own line", () => {
      const fromName = "Café Zürich — 注文 🎉";
      const { headers } = split(build({ fromName }));
      expect(headers).toMatch(/^[\x20-\x7e\r\n]*$/);
      for (const line of headers.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
      expect(headers).toContain(`\r\n <${address}>\r\nTo: `);
      expect(readFrom(headerMap(headers).get("from") ?? "")).toEqual({ name: fromName, address });
    });

    it("never cuts a character in two in a long name", () => {
      const fromName = "🎉".repeat(30);
      expect(readFrom(fromHeader({ fromName }))).toEqual({ name: fromName, address });
    });

    it("encodes a long plain name, so no line passes 78 characters", () => {
      const fromName = "Example Shop Customer Support Team ".repeat(3).trim();
      const { headers } = split(build({ fromName }));
      for (const line of headers.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78);
      expect(readFrom(headerMap(headers).get("from") ?? "")).toEqual({ name: fromName, address });
    });

    it("encodes a name that looks like an encoded word, so it is not read as one", () => {
      const fromName = "=?UTF-8?B?QQ==?=";
      const value = fromHeader({ fromName });
      expect(value).not.toBe(`${fromName} <${address}>`);
      expect(readFrom(value)).toEqual({ name: fromName, address });
    });

    it("keeps the Message-ID on the address's domain", () => {
      const map = headerMap(split(build({ fromName: "Example Shop" })).headers);
      expect(map.get("message-id")).toBe("<msg_example123@verified.example.com>");
    });

    it("refuses a control character, so a name cannot add its own headers", () => {
      for (const fromName of [
        "Shop\r\nBcc: someone@example.net",
        "Shop\nBcc: someone@example.net",
        "Shop\0",
        "Shop\tShop",
        "Shop\u007f",
        "Shop\u0085",
      ]) {
        expect(failure({ fromName })).toMatchObject({
          code: "invalid_from_name",
          field: "fromName",
        });
      }
    });

    it("refuses a character that changes the text direction, so a name cannot read backwards", () => {
      // U+202A to U+202E and U+2066 to U+2069. One at a time, so a gap in the list is caught.
      for (const code of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
        expect(failure({ fromName: `Shop${String.fromCodePoint(code)}Shop` })).toMatchObject({
          code: "invalid_from_name",
          field: "fromName",
        });
      }
      expect(failure({ fromName: "Shop\u202e moc.elpmaxe@pleh" }).code).toBe("invalid_from_name");
    });

    it("still writes Arabic and Hebrew names, and the plain left and right marks", () => {
      for (const fromName of ["مكتبة النور", "חנות דוגמה", "Shop\u200e Shop\u200f"]) {
        expect(readFrom(fromHeader({ fromName }))).toEqual({ name: fromName, address });
      }
    });

    it("still refuses a name inside the from address", () => {
      expect(failure({ from: `Example Shop <${address}>` }).code).toBe("invalid_email");
    });
  });

  describe("addresses and IDs", () => {
    it("refuses a sender or recipient with a line break", () => {
      expect(failure({ to: "reader@example.org\r\nBcc: x@example.net" })).toMatchObject({
        code: "invalid_email",
        field: "to",
      });
      expect(failure({ from: "hello@example.com\r\nBcc: x@example.net" })).toMatchObject({
        code: "invalid_email",
        field: "from",
      });
    });

    it("refuses an address that is not plain, such as a list or a display name", () => {
      expect(failure({ to: "a@example.org, b@example.org" }).code).toBe("invalid_email");
      expect(failure({ to: "Reader <reader@example.org>" }).code).toBe("invalid_email");
      expect(failure({ to: "no-at-sign" }).code).toBe("invalid_email");
    });

    it("refuses a message ID with odd characters", () => {
      expect(failure({ messageId: "msg_x>\r\nBcc: y" })).toMatchObject({
        code: "invalid_message_id",
        field: "messageId",
      });
      expect(failure({ messageId: "" }).code).toBe("invalid_message_id");
    });

    it("refuses a date that is not real", () => {
      expect(failure({ date: new Date("not a date") }).code).toBe("invalid_date");
    });
  });

  describe("body", () => {
    it("refuses an email with no text and no HTML", () => {
      expect(failure({ text: undefined, html: undefined })).toMatchObject({
        code: "empty_body",
        field: "text",
      });
      expect(failure({ text: "", html: "" }).code).toBe("empty_body");
    });
  });

  describe("unsubscribe", () => {
    it("adds no unsubscribe headers when none is given", () => {
      const map = headerMap(split(build()).headers);
      expect(map.has("list-unsubscribe")).toBe(false);
      expect(map.has("list-unsubscribe-post")).toBe(false);
    });

    it("refuses a marketing email with no unsubscribe link, so it cannot be left out", () => {
      expect(failure({ stream: "marketing" })).toMatchObject({
        code: "missing_unsubscribe",
        field: "unsubscribe",
      });
    });

    it("refuses any stream that is not plainly transactional when there is no link", () => {
      expect(failure({ stream: "promotion" as never }).code).toBe("missing_unsubscribe");
      expect(failure({ stream: undefined as never }).code).toBe("missing_unsubscribe");
    });

    it("builds a marketing email that has the link, with both headers", () => {
      const map = headerMap(
        split(
          build({
            stream: "marketing",
            unsubscribe: { url: "https://links.example.com/u/abc123" },
          }),
        ).headers,
      );
      expect(map.get("list-unsubscribe")).toBe("<https://links.example.com/u/abc123>");
      expect(map.get("list-unsubscribe-post")).toBe("List-Unsubscribe=One-Click");
    });

    it("adds List-Unsubscribe and List-Unsubscribe-Post for one-click unsubscribe", () => {
      const map = headerMap(
        split(
          build({
            unsubscribe: {
              url: "https://links.example.com/u/abc123",
              mailto: "mailto:unsubscribe@verified.example.com?subject=unsubscribe",
            },
          }),
        ).headers,
      );
      expect(map.get("list-unsubscribe")).toBe(
        "<https://links.example.com/u/abc123>, <mailto:unsubscribe@verified.example.com?subject=unsubscribe>",
      );
      expect(map.get("list-unsubscribe-post")).toBe("List-Unsubscribe=One-Click");
    });

    it("works with the link alone", () => {
      const map = headerMap(
        split(build({ unsubscribe: { url: "https://links.example.com/u/abc123" } })).headers,
      );
      expect(map.get("list-unsubscribe")).toBe("<https://links.example.com/u/abc123>");
    });

    it("refuses a link that is not https", () => {
      expect(failure({ unsubscribe: { url: "http://links.example.com/u/abc" } })).toMatchObject({
        code: "invalid_unsubscribe",
        field: "unsubscribe.url",
      });
    });

    it("refuses a link with a space, an angle bracket or a line break", () => {
      for (const url of [
        "https://links.example.com/u/a b",
        "https://links.example.com/u/a>",
        "https://links.example.com/u/a\r\nBcc: x@example.net",
      ]) {
        expect(failure({ unsubscribe: { url } }).code).toBe("invalid_unsubscribe");
      }
    });

    it("refuses a mailto link that is not valid", () => {
      expect(
        failure({
          unsubscribe: {
            url: "https://links.example.com/u/abc",
            mailto: "unsubscribe@example.com",
          },
        }),
      ).toMatchObject({ code: "invalid_unsubscribe", field: "unsubscribe.mailto" });
    });
  });
});
