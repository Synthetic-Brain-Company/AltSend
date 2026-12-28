// Builds and reads the unsubscribe link for one marketing email (D-024). No I/O.
//
// The link is https://<tracking host>/unsubscribe/<message ID>.<signature>
// - The host comes from config. Nothing here names a domain.
// - The link holds our message ID and never an email address, so a log line with a link in it
//   holds no personal data.
// - The signature is an HMAC-SHA256 made with a secret from config. Nobody can make a link for
//   a message that is not theirs, and a changed message ID or signature is refused.
// - Mail is read for months, so a link does not expire.
// - The secret can change without breaking old links (D-026). Put the new secret in `secret` and
//   move the old one into `previousSecrets`. New links use the newest secret. Links made with any
//   secret in the list still work.
//
// The route that receives the link is in `apps/api` (D-051). A GET only shows a page and a POST
// unsubscribes, because link scanners open every link in a mail with a GET.

export type UnsubscribeConfig = {
  // The tracking host, for example https://links.example.com. It must be https. A path is fine.
  baseUrl: string;
  // Signs every new link. At least 32 characters.
  secret: string;
  // Old secrets that still read links already sent. Never signs. Each at least 32 characters.
  // To change the secret: move the current one here, then set the new one in `secret`. Take an
  // old secret out only when you want every link it signed to stop working, for example if it leaked.
  previousSecrets?: readonly string[] | undefined;
};

export const UNSUBSCRIBE_PATH = "/unsubscribe/";

const MIN_SECRET_LENGTH = 32;
const MESSAGE_ID = /^[A-Za-z0-9_]{1,64}$/;
const BASE64_URL = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();

// A bad config is a mistake in our own settings, not in a request. So it throws, and the
// message never holds the secret.
function checkSecret(secret: string, label = "The unsubscribe secret"): void {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`${label} must be at least ${MIN_SECRET_LENGTH} characters. Fix the setting.`);
  }
}

// Every secret that may read a link, the newest first.
function readingSecrets(config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">): string[] {
  checkSecret(config.secret);
  const previous = config.previousSecrets ?? [];
  for (const secret of previous) checkSecret(secret, "An old unsubscribe secret");
  return [config.secret, ...previous];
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

// Throws when a secret is too short. For start-up, so a bad setting is found at once and not at
// the first click (D-051). The message never holds a secret.
export function checkUnsubscribeSecrets(
  config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">,
): void {
  readingSecrets(config);
}

// The link for one message. The same message always gets the same link, so a retry builds the
// same email. The message ID is ours (msg_...), never an email address.
export async function buildUnsubscribeLink(
  config: UnsubscribeConfig,
  messageId: string,
): Promise<string> {
  const base = checkBaseUrl(config.baseUrl);
  // The old secrets are checked too, so a bad list stops at start-up and not at the first click.
  readingSecrets(config);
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
  config: Pick<UnsubscribeConfig, "secret" | "previousSecrets">,
  token: string,
): Promise<string | null> {
  const secrets = readingSecrets(config);
  const parts = token.split(".");
  const [messageId, encoded] = parts;
  if (parts.length !== 2 || messageId === undefined || encoded === undefined) return null;
  if (!MESSAGE_ID.test(messageId)) return null;
  const signature = fromBase64Url(encoded);
  // The last character of a signature has spare bits, so more than one spelling would decode to
  // the same bytes. Only the one we wrote is accepted, so each message has exactly one link.
  if (signature === null || toBase64Url(signature) !== encoded) return null;
  // The newest secret first. verify compares in constant time.
  for (const secret of secrets) {
    const valid = await crypto.subtle.verify(
      "HMAC",
      await key(secret, "verify"),
      signature,
      signedBytes(messageId),
    );
    if (valid) return messageId;
  }
  return null;
}
