// Where the body of an email is kept (D-005, D-030, D-031). Postgres holds no body.
// The body goes to R2, under the key `accountId/messageId`.
//
// This file has no imports, so the Worker tests can load it as it is. It holds the key rule,
// the saved format, and an adapter for an R2 bucket. It never logs. A body is private text:
// it is never put in an error, a log or an activity entry.

export type MessageBody = {
  text?: string | undefined;
  html?: string | undefined;
};

export type BodyRef = { accountId: string; messageId: string };

export type BodyStore = {
  // Saves the body. Throws when it cannot, so the caller can undo its own work.
  put: (ref: BodyRef, body: MessageBody) => Promise<void>;
  // Returns null when there is no body for this message.
  get: (ref: BodyRef) => Promise<MessageBody | null>;
};

// The small part of an R2 bucket that we use. A real `R2Bucket` fits it.
export type BodyBucket = {
  put: (
    key: string,
    value: string,
    options?: { httpMetadata?: { contentType?: string } },
  ) => Promise<unknown>;
  get: (key: string) => Promise<{ text: () => Promise<string> } | null>;
};

// Our own IDs only have letters, digits and an underscore. Anything else (a slash, dots, a
// space) could point at another account's folder, so it is refused.
const KEY_PART = /^[A-Za-z0-9_]{1,64}$/;

export function bodyKey(ref: BodyRef): string {
  if (!KEY_PART.test(ref.accountId) || !KEY_PART.test(ref.messageId)) {
    throw new Error("The account ID or the message ID is not valid for a body key.");
  }
  return `${ref.accountId}/${ref.messageId}`;
}

// True when the email has no text and no HTML. The email builder uses the same rule.
export function isEmptyBody(body: MessageBody): boolean {
  const noText = body.text === undefined || body.text === "";
  const noHtml = body.html === undefined || body.html === "";
  return noText && noHtml;
}

export function serializeBody(body: MessageBody): string {
  const value: Record<string, string> = {};
  if (body.text !== undefined) value.text = body.text;
  if (body.html !== undefined) value.html = body.html;
  return JSON.stringify(value);
}

export function parseBody(raw: string): MessageBody {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // The parser's own message can quote part of the text. A body must never reach an error.
    throw new Error("The saved body is not valid.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("The saved body is not valid.");
  }
  const { text, html } = value as Record<string, unknown>;
  if (
    (text !== undefined && typeof text !== "string") ||
    (html !== undefined && typeof html !== "string")
  ) {
    throw new Error("The saved body is not valid.");
  }
  return { text, html };
}

export function createR2BodyStore(bucket: BodyBucket): BodyStore {
  return {
    async put(ref, body) {
      await bucket.put(bodyKey(ref), serializeBody(body), {
        httpMetadata: { contentType: "application/json" },
      });
    },
    async get(ref) {
      const object = await bucket.get(bodyKey(ref));
      if (object === null) return null;
      return parseBody(await object.text());
    },
  };
}

// Deleting a body (D-109). It is a separate type from the body store on purpose: the code that
// sends an email can read and write bodies, and only the cleanup job can delete one.
export type BodyEraser = {
  // Deletes the body. It does not fail when there is none, so it is safe to repeat. Throws when
  // it cannot, so the caller does not mark the body as deleted.
  delete: (ref: BodyRef) => Promise<void>;
};

// The small part of an R2 bucket that deleting needs. A real `R2Bucket` fits it.
export type BodyDeleteBucket = {
  delete: (key: string) => Promise<unknown>;
};

export function createR2BodyEraser(bucket: BodyDeleteBucket): BodyEraser {
  return {
    async delete(ref) {
      await bucket.delete(bodyKey(ref));
    },
  };
}
