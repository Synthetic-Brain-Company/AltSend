// Builds one raw email (MIME) for SES. It does not send anything and has no I/O.
// Same input gives the same output, so a retry builds the same email.

export type MimeInput = {
  // Our message ID, for example msg_abc. Used in the Message-ID header.
  messageId: string;
  from: string;
  to: string;
  subject: string;
  // At least one of text or html is required. With both, the email is multipart/alternative.
  text?: string | undefined;
  html?: string | undefined;
  date: Date;
  // Marketing mail sets this. It adds List-Unsubscribe and List-Unsubscribe-Post.
  unsubscribe?: { url: string; mailto?: string };
};

export type MimeError = {
  code:
    | "invalid_email"
    | "invalid_subject"
    | "invalid_message_id"
    | "invalid_date"
    | "empty_body"
    | "invalid_unsubscribe";
  message: string;
  field: string;
};

export type MimeResult = { ok: true; mime: string } | { ok: false; error: MimeError };

const CRLF = "\r\n";
// A plain address only. Display names are not supported yet.
const ADDRESS = /^[^\s<>()[\],;:"\\@]+@[^\s<>()[\],;:"\\@]+\.[^\s<>()[\],;:"\\@]+$/;
const MESSAGE_ID = /^[A-Za-z0-9_]{1,64}$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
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
function encodeSubject(subject: string): string {
  if (PRINTABLE_ASCII.test(subject) && subject.length <= MAX_PLAIN_SUBJECT) return subject;
  const encoder = new TextEncoder();
  const words: string[] = [];
  let chunk = "";
  let chunkBytes = 0;
  for (const char of subject) {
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
  return words.map((word) => `=?UTF-8?B?${toBase64(encoder.encode(word))}?=`).join(`${CRLF} `);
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
  const { messageId, from, to, subject, text, html, date, unsubscribe } = input;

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
  // A line break in a header would let text add its own headers.
  if (/[\r\n\0]/.test(subject)) {
    return fail("invalid_subject", "The subject cannot have a line break. Remove it.", "subject");
  }
  if (Number.isNaN(date.getTime())) {
    return fail("invalid_date", "The date is not valid.", "date");
  }
  const textBody = text === undefined || text === "" ? null : text;
  const htmlBody = html === undefined || html === "" ? null : html;
  if (textBody === null && htmlBody === null) {
    return fail("empty_body", "The email needs a text body or an HTML body.", "text");
  }

  const headers = [
    `Date: ${formatDate(date)}`,
    `From: ${from}`,
    `To: ${to}`,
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
