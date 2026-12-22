import { describe, expect, it } from "vitest";
import { buildRawMime, type MimeInput } from "./mime.js";

const base: MimeInput = {
  messageId: "msg_example123",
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
