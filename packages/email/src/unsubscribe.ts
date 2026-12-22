// Builds and reads the unsubscribe link for one marketing email (D-024). No I/O.
//
// The link is https://<tracking host>/unsubscribe/<message ID>.<signature>
// - The host comes from config. Nothing here names a domain.
// - The link holds our message ID and never an email address, so a log line with a link in it
//   holds no personal data.
// - The signature is an HMAC-SHA256 made with a secret from config. Nobody can make a link for
//   a message that is not theirs, and a changed message ID or signature is refused.
// - Mail is read for months, so a link does not expire.
//
// The route that receives the link is not built yet. When it is, a GET must only show a page and
// a POST must unsubscribe, because link scanners open every link in a mail with a GET.

export type UnsubscribeConfig = {
  // The tracking host, for example https://links.example.com. It must be https. A path is fine.
  baseUrl: string;
  // Signs the links. At least 32 characters. Changing it breaks every link already sent.
  secret: string;
};

export const UNSUBSCRIBE_PATH = "/unsubscribe/";

const MIN_SECRET_LENGTH = 32;
const MESSAGE_ID = /^[A-Za-z0-9_]{1,64}$/;
const BASE64_URL = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();

// A bad config is a mistake in our own settings, not in a request. So it throws, and the
// message never holds the secret.
function checkSecret(secret: string): void {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `The unsubscribe secret must be at least ${MIN_SECRET_LENGTH} characters. Fix the setting.`,
    );
  }
}

function checkBaseUrl(baseUrl: string): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("The unsubscribe base URL is not a valid URL. Fix the setting.");
  }
  if (
    url.protocol !== "https:" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error(
      "The unsubscribe base URL must start with https:// and have no query, no fragment and no login. Fix the setting.",
    );
  }
  return url;
}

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

// The words "unsubscribe:" keep a signature made here from fitting any other use of the secret.
function signedBytes(messageId: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(`unsubscribe:${messageId}`);
}

// The link for one message. The same message always gets the same link, so a retry builds the
// same email. The message ID is ours (msg_...), never an email address.
export async function buildUnsubscribeLink(
  config: UnsubscribeConfig,
  messageId: string,
): Promise<string> {
  const base = checkBaseUrl(config.baseUrl);
  checkSecret(config.secret);
  if (!MESSAGE_ID.test(messageId)) {
    throw new Error("The message ID can hold only letters, numbers and underscores.");
  }
  const signature = await crypto.subtle.sign(
    "HMAC",
    await key(config.secret, "sign"),
    signedBytes(messageId),
  );
  const path = base.pathname.replace(/\/+$/, "");
  return `${base.origin}${path}${UNSUBSCRIBE_PATH}${messageId}.${toBase64Url(new Uint8Array(signature))}`;
}

// Reads the last part of a link (what follows /unsubscribe/). Gives the message ID when the
// signature is right, and null for anything else. It never says why, so a caller cannot guess.
export async function readUnsubscribeToken(
  config: Pick<UnsubscribeConfig, "secret">,
  token: string,
): Promise<string | null> {
  checkSecret(config.secret);
  const parts = token.split(".");
  const [messageId, encoded] = parts;
  if (parts.length !== 2 || messageId === undefined || encoded === undefined) return null;
  if (!MESSAGE_ID.test(messageId)) return null;
  const signature = fromBase64Url(encoded);
  // The last character of a signature has spare bits, so more than one spelling would decode to
  // the same bytes. Only the one we wrote is accepted, so each message has exactly one link.
  if (signature === null || toBase64Url(signature) !== encoded) return null;
  // verify compares in constant time.
  const valid = await crypto.subtle.verify(
    "HMAC",
    await key(config.secret, "verify"),
    signature,
    signedBytes(messageId),
  );
  return valid ? messageId : null;
}
