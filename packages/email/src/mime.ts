import { addToHtml, addToText, unsubscribeFooter } from "./footer.js";

// Builds one raw email (MIME) for SES. It does not send anything and has no I/O.
// Same input gives the same output, so a retry builds the same email.

export type MimeInput = {
  // Our message ID, for example msg_abc. Used in the Message-ID header.
  messageId: string;
  // Which stream this email is on. A marketing email must have an unsubscribe link, so a
  // marketing email without one is refused (D-024). Transactional mail passes none.
  stream: "transactional" | "marketing";
  // The address only, with no name in it.
  from: string;
  // The name people see in their inbox (D-020, D-022). Optional. The builder writes it safely.
  fromName?: string | undefined;
  to: string;
  // Where a reply goes (D-134). Optional. A plain address, with no name in it. Without it, a reply
  // goes to `from`.
  replyTo?: string | undefined;
  subject: string;
  // At least one of text or html is required. With both, the email is multipart/alternative.
  text?: string | undefined;
  html?: string | undefined;
  date: Date;
  // Required for marketing. It adds List-Unsubscribe and List-Unsubscribe-Post.
  // Build the link with buildUnsubscribeLink.
  unsubscribe?: { url: string; mailto?: string };
};

export type MimeError = {
  code:
    | "invalid_email"
    | "invalid_from_name"
    | "invalid_subject"
    | "invalid_message_id"
    | "invalid_date"
    | "empty_body"
    | "invalid_unsubscribe"
    | "missing_unsubscribe";
  message: string;
  field: string;
};

export type MimeResult = { ok: true; mime: string } | { ok: false; error: MimeError };

const CRLF = "\r\n";
// A plain address only. A name goes in `fromName`, never in `from`.
const ADDRESS = /^[^\s<>()[\],;:"\\@]+@[^\s<>()[\],;:"\\@]+\.[^\s<>()[\],;:"\\@]+$/;
const MESSAGE_ID = /^[A-Za-z0-9_]{1,64}$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
// A control character in a header could add a header line or hide text. A character that
// changes the text direction (U+202A to U+202E and U+2066 to U+2069) can make a name read
// backwards and hide its end. Arabic and Hebrew letters and the plain marks (U+200E, U+200F) are fine.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
// Words made only of characters that need no quotes (RFC 5322 "atext"), joined by single spaces.
const PLAIN_NAME = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+( [A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/;
const MAX_HEADER_LINE = 78;
const MAX_PLAIN_SUBJECT = 70;
// "Subject: " takes 9 characters and "=?UTF-8?B?" with "?=" take 12. 42 bytes become 56
// base64 characters, so the first line is 77 characters and no line passes 78.
const MAX_WORD_BYTES = 42;

function fail(code: MimeError["code"], message: string, field: string): MimeResult {
  return { ok: false, error: { code, message, field } };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64Lines(text: string): string {
  const encoded = toBase64(new TextEncoder().encode(text));
  const lines: string[] = [];
  for (let i = 0; i < encoded.length; i += 76) lines.push(encoded.slice(i, i + 76));
  return lines.join(CRLF);
}

// RFC 2047. Splits on whole characters, so no character is cut in two.
function encodeWords(text: string): string[] {
  const encoder = new TextEncoder();
  const words: string[] = [];
  let chunk = "";
  let chunkBytes = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (chunkBytes + size > MAX_WORD_BYTES) {
      words.push(chunk);
      chunk = "";
      chunkBytes = 0;
    }
    chunk += char;
    chunkBytes += size;
  }
  if (chunk !== "") words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${toBase64(encoder.encode(word))}?=`);
}

function encodeSubject(subject: string): string {
  if (PRINTABLE_ASCII.test(subject) && subject.length <= MAX_PLAIN_SUBJECT) return subject;
  return encodeWords(subject).join(`${CRLF} `);
}

// The value of the From header (RFC 5322 and RFC 2047). The name is the part people see.
// - Plain words go in as they are: Example Shop <hello@example.com>
// - A comma, quote, dot or other special character goes in quotes, with " and \ escaped.
// - Accents, other scripts, a long name, or text that looks like an encoded word go in encoded
//   words, each on its own line. The address then follows on its own line.
function formatFrom(address: string, fromName: string): string {
  const name = fromName.trim();
  if (name === "") return address;
  if (PRINTABLE_ASCII.test(name) && !name.includes("=?")) {
    const phrase = PLAIN_NAME.test(name) ? name : `"${name.replace(/["\\]/g, "\\$&")}"`;
    const line = `${phrase} <${address}>`;
    if ("From: ".length + line.length <= MAX_HEADER_LINE) return line;
  }
  return `${encodeWords(name).join(`${CRLF} `)}${CRLF} <${address}>`;
}

function formatDate(date: Date): string {
  return date.toUTCString().replace("GMT", "+0000");
}

function part(contentType: string, body: string): string {
  return [
    `Content-Type: ${contentType}; charset=utf-8`,
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(body),
  ].join(CRLF);
}

export function buildRawMime(input: MimeInput): MimeResult {
  const { messageId, stream, from, fromName, to, replyTo, subject, text, html, date, unsubscribe } =
    input;

  if (!MESSAGE_ID.test(messageId)) {
    return fail(
      "invalid_message_id",
      "The message ID can hold only letters, numbers and underscores. Use the ID we made.",
      "messageId",
    );
  }
  if (!ADDRESS.test(from)) {
    return fail("invalid_email", "The sender address is not valid. Fix it and try again.", "from");
  }
  if (!ADDRESS.test(to)) {
    return fail("invalid_email", "The recipient address is not valid. Fix it and try again.", "to");
  }
  if (replyTo !== undefined && !ADDRESS.test(replyTo)) {
    return fail(
      "invalid_email",
      "The reply-to address is not valid. Fix it and try again.",
      "replyTo",
    );
  }
  if (fromName !== undefined && CONTROL_CHARACTER.test(fromName)) {
    return fail(
      "invalid_from_name",
      "The from name cannot have a line break, a control character or a character that changes the text direction. Remove it.",
      "fromName",
    );
  }
  // A line break in a header would let text add its own headers.
  if (/[\r\n\0]/.test(subject)) {
    return fail("invalid_subject", "The subject cannot have a line break. Remove it.", "subject");
  }
  if (Number.isNaN(date.getTime())) {
    return fail("invalid_date", "The date is not valid.", "date");
  }
  // Anything that is not plainly transactional counts as marketing, so a wrong value cannot skip this.
  if (stream !== "transactional" && unsubscribe === undefined) {
    return fail(
      "missing_unsubscribe",
      "A marketing email must have an unsubscribe link. Add one and try again.",
      "unsubscribe",
    );
  }
  const plainText = text === undefined || text === "" ? null : text;
  const plainHtml = html === undefined || html === "" ? null : html;
  if (plainText === null && plainHtml === null) {
    return fail("empty_body", "The email needs a text body or an HTML body.", "text");
  }

  const headers = [
    `Date: ${formatDate(date)}`,
    `From: ${formatFrom(from, fromName ?? "")}`,
    `To: ${to}`,
    ...(replyTo === undefined ? [] : [`Reply-To: ${replyTo}`]),
    `Subject: ${encodeSubject(subject)}`,
    `Message-ID: <${messageId}@${from.slice(from.lastIndexOf("@") + 1)}>`,
    "MIME-Version: 1.0",
  ];

  if (unsubscribe) {
    const { url, mailto } = unsubscribe;
    if (!/^https:\/\/[^\s<>"]+$/.test(url)) {
      return fail(
        "invalid_unsubscribe",
        "The unsubscribe link must start with https:// and have no spaces.",
        "unsubscribe.url",
      );
    }
    if (mailto !== undefined && !/^mailto:[^\s<>"]+$/.test(mailto)) {
      return fail(
        "invalid_unsubscribe",
        "The unsubscribe mailto link must start with mailto: and have no spaces.",
        "unsubscribe.mailto",
      );
    }
    const targets = [url, ...(mailto === undefined ? [] : [mailto])].map((t) => `<${t}>`);
    headers.push(`List-Unsubscribe: ${targets.join(", ")}`);
    headers.push("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  }

  // The same link is in the words (D-120), so a person whose mail app hides the headers can still
  // unsubscribe. It is added here, where the headers are, so no marketing email has one without
  // the other.
  const footer = unsubscribe === undefined ? null : unsubscribeFooter(unsubscribe.url);
  const textBody = plainText === null || footer === null ? plainText : addToText(plainText, footer);
  const htmlBody = plainHtml === null || footer === null ? plainHtml : addToHtml(plainHtml, footer);

  if (textBody !== null && htmlBody !== null) {
    // Base64 has no underscore, so this boundary can never appear inside a body.
    const boundary = `=_altsend_${messageId}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const body = [
      `--${boundary}`,
      part("text/plain", textBody),
      `--${boundary}`,
      part("text/html", htmlBody),
      `--${boundary}--`,
    ].join(CRLF);
    return { ok: true, mime: `${headers.join(CRLF)}${CRLF}${CRLF}${body}${CRLF}` };
  }

  const only = textBody !== null ? part("text/plain", textBody) : part("text/html", htmlBody ?? "");
  return { ok: true, mime: `${headers.join(CRLF)}${CRLF}${only}${CRLF}` };
}
