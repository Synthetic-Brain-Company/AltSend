import { checkUnsubscribeSecrets, type UnsubscribeConfig } from "./unsubscribe.js";

// Open and click tracking for one marketing email (D-136). No I/O.
//
// - The open link is https://<tracking host>/t/o/<message ID>.<signature>. It is a one-pixel picture.
// - A click link is https://<tracking host>/t/c/<message ID>.<link>.<signature>. The link holds the
//   address that the person goes to, and the signature covers it. Nobody can make a link that
//   sends a person to an address of their own choice: that would be an open redirect. A changed
//   message ID, address or signature is refused.
// - It uses the same host and the same secrets as the unsubscribe link (D-024, D-026). Every
//   signature starts with a word ("open:", "click:") that keeps it from fitting any other use of
//   the secret, the unsubscribe link included.
// - A link holds our message ID and never an email address. The address that a person goes to is
//   in the link, so it is never saved by us.
// - Mail is read for months, so a link does not expire.
//
// The routes that receive the links are in `apps/api`. What counts as a real open or a likely
// program is decided in `packages/safeguards`.

export const OPEN_PATH = "/t/o/";
export const CLICK_PATH = "/t/c/";
// The longest address that is tracked. A longer one is left as it is.
export const MAX_TRACKED_URL_LENGTH = 2000;

const MESSAGE_ID = /^[A-Za-z0-9_]{1,64}$/;
const BASE64_URL = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!BASE64_URL.test(text)) return null;
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function key(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

async function sign(secret: string, text: string): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await key(secret, "sign"),
    encoder.encode(text),
  );
  return toBase64Url(new Uint8Array(signature));
}

// True when one of the secrets made this signature. The newest secret first. Only the one spelling
// that we write is accepted, so each link has exactly one form.
async function verify(
  config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">,
  text: string,
  encoded: string,
): Promise<boolean> {
  const signature = fromBase64Url(encoded);
  if (signature === null || toBase64Url(signature) !== encoded) return false;
  for (const secret of [config.secret, ...(config.previousSecrets ?? [])]) {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await key(secret, "verify"),
      signature,
      encoder.encode(text),
    );
    if (valid) return true;
  }
  return false;
}

function prefix(config: UnsubscribeConfig): string {
  let url: URL;
  try {
    url = new URL(config.baseUrl);
  } catch {
    throw new Error("The tracking base URL is not a valid URL. Fix the setting.");
  }
  if (url.protocol !== "https:" || url.search !== "" || url.hash !== "" || url.username !== "") {
    throw new Error("The tracking base URL must start with https:// and have no query. Fix it.");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

// The address a click goes to, when it is one that we may track and redirect to: a plain http or
// https address with a host, no login, no space or control character, and not too long. Gives the
// address in its normal form, or null.
export function trackableUrl(value: string): string | null {
  if (value.length === 0 || value.length > MAX_TRACKED_URL_LENGTH) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point.
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.hostname === "" || url.username !== "" || url.password !== "") return null;
  return url.href;
}

async function linkKey(url: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(url));
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// The one-pixel picture link for one message. The same message always gets the same link.
export async function buildOpenLink(config: UnsubscribeConfig, messageId: string): Promise<string> {
  checkUnsubscribeSecrets(config);
  if (!MESSAGE_ID.test(messageId)) {
    throw new Error("The message ID can hold only letters, numbers and underscores.");
  }
  const base = prefix(config);
  return `${base}${OPEN_PATH}${messageId}.${await sign(config.secret, `open:${messageId}`)}`;
}

// The link for one address in one message, or null when the address cannot be tracked.
export async function buildClickLink(
  config: UnsubscribeConfig,
  messageId: string,
  address: string,
): Promise<string | null> {
  checkUnsubscribeSecrets(config);
  if (!MESSAGE_ID.test(messageId)) {
    throw new Error("The message ID can hold only letters, numbers and underscores.");
  }
  const url = trackableUrl(address);
  if (url === null) return null;
  const base = prefix(config);
  const encodedUrl = toBase64Url(encoder.encode(url));
  const signature = await sign(config.secret, `click:${messageId}.${encodedUrl}`);
  return `${base}${CLICK_PATH}${messageId}.${encodedUrl}.${signature}`;
}

// Reads the last part of an open link (what follows /t/o/). Gives the message ID when the
// signature is right, and null for anything else. It never says why.
export async function readOpenToken(
  config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">,
  token: string,
): Promise<string | null> {
  checkUnsubscribeSecrets(config);
  const parts = token.split(".");
  const [messageId, encoded] = parts;
  if (parts.length !== 2 || messageId === undefined || encoded === undefined) return null;
  if (!MESSAGE_ID.test(messageId)) return null;
  return (await verify(config, `open:${messageId}`, encoded)) ? messageId : null;
}

export type ClickTarget = {
  messageId: string;
  // The address to go to. It passed `trackableUrl`.
  url: string;
  // A short fixed code for this address in this message, to tell one link from another.
  linkKey: string;
};

// Reads the last part of a click link (what follows /t/c/). Gives the message and the address when
// the signature is right and the address is one that we may redirect to, and null for anything
// else. It never says why.
export async function readClickToken(
  config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">,
  token: string,
): Promise<ClickTarget | null> {
  checkUnsubscribeSecrets(config);
  const parts = token.split(".");
  const [messageId, encodedUrl, encodedSignature] = parts;
  if (
    parts.length !== 3 ||
    messageId === undefined ||
    encodedUrl === undefined ||
    encodedSignature === undefined ||
    !MESSAGE_ID.test(messageId)
  ) {
    return null;
  }
  if (!(await verify(config, `click:${messageId}.${encodedUrl}`, encodedSignature))) return null;
  const bytes = fromBase64Url(encodedUrl);
  if (bytes === null || toBase64Url(bytes) !== encodedUrl) return null;
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return null;
  }
  // Checked again, so a link that was signed for an address that we no longer allow is refused.
  const url = trackableUrl(text);
  if (url === null || url !== text) return null;
  return { messageId, url, linkKey: await linkKey(url) };
}

// An href in an HTML tag: `<a ... href="...">`, with either kind of quote.
const ANCHOR_HREF = /(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gis;

// The address in an href, with `&amp;` read as `&`. Gives null when it has another character
// reference, so we never guess what it means.
function readHref(value: string): string | null {
  const text = value.replaceAll("&amp;", "&");
  return /&#?[A-Za-z0-9]+;/.test(text) ? null : text.trim();
}

// Adds tracking to the HTML of one marketing email: each http or https link goes through a click
// link, and a one-pixel picture is added at the end of the body. A link that cannot be tracked, a
// `mailto:` link, a link inside the page (`#`) and a link to our own tracking host are left as
// they are. Call it before the unsubscribe footer is added, so that link is never rewritten.
export async function addTracking(
  config: UnsubscribeConfig,
  messageId: string,
  html: string,
): Promise<string> {
  const base = prefix(config);
  const baseOrigin = new URL(base).origin;
  const matches = [...html.matchAll(ANCHOR_HREF)];
  const replacements: { start: number; end: number; text: string }[] = [];
  for (const match of matches) {
    const [whole, head, quote, value] = match;
    if (head === undefined || quote === undefined || value === undefined) continue;
    const address = readHref(value);
    if (address === null) continue;
    const url = trackableUrl(address);
    if (url === null) continue;
    // Our own links (the unsubscribe link, a tracking link) are never wrapped again.
    if (new URL(url).origin === baseOrigin) continue;
    const link = await buildClickLink(config, messageId, url);
    if (link === null || match.index === undefined) continue;
    replacements.push({
      start: match.index,
      end: match.index + whole.length,
      text: `${head}${quote}${link}${quote}`,
    });
  }
  let result = html;
  for (const { start, end, text } of replacements.reverse()) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  const pixel = `<img src="${await buildOpenLink(config, messageId)}" width="1" height="1" alt="" style="display:none">`;
  const close = result.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  return close === -1 ? result + pixel : result.slice(0, close) + pixel + result.slice(close);
}
