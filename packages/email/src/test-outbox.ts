import type { SendRawEmailInput, SendRawEmailResult } from "./ses.js";

// The test outbox (D-143). In a test environment, an email is saved here and not sent to SES, so a
// test can read the exact email that Alt Send would have sent. Nothing leaves our account.
//
// It works only when the setting `ENV` is exactly `test`. Any other value, or no value, is the real
// thing. A test checks that, and a scan test checks that no committed Worker config sets `ENV`.
// This file does not check the setting itself: the caller does, with `isTestEnvironment`, so the
// one check is in one place.
//
// The outbox keeps the whole raw email, including the address it was sent to, for as long as the
// bucket keeps it. It is made for made-up people at example.org and example.com only (CLAUDE.md,
// rule 6). It is never logged.

export const TEST_OUTBOX_PREFIX = "test-outbox/";
// The same shape as an ID that SES accepts from us (see `sendRawEmail`).
const MESSAGE_ID = /^[A-Za-z0-9_]{1,64}$/;

// The part of an R2 bucket that the outbox needs.
export type OutboxBucket = {
  put: (
    key: string,
    value: string,
    options?: { httpMetadata?: { contentType?: string } },
  ) => Promise<unknown>;
  get: (key: string) => Promise<{ text: () => Promise<string> } | null>;
};

// True only for the exact text `test`. A missing value, `Test`, `testing` and `production` are all
// false, so a typo can never switch the outbox on.
export function isTestEnvironment(value: unknown): boolean {
  return value === "test";
}

const keyOf = (messageId: string) => `${TEST_OUTBOX_PREFIX}${messageId}.eml`;

// Saves one raw email, in the place of `sendRawEmail`. It answers the same way, so the code that
// sends does not know the difference. Saving the same message ID again replaces the email, so a
// retry leaves one email and not two.
export async function storeInTestOutbox(
  bucket: OutboxBucket,
  input: SendRawEmailInput,
): Promise<SendRawEmailResult> {
  if (!MESSAGE_ID.test(input.messageId)) {
    return {
      ok: false,
      error: {
        code: "ses_invalid_request",
        message: "The message ID is not valid.",
        retryable: false,
        maybeSent: false,
      },
    };
  }
  try {
    await bucket.put(keyOf(input.messageId), input.mime, {
      httpMetadata: { contentType: "message/rfc822" },
    });
  } catch {
    // Nothing was saved, so the email was not "sent": it is safe to try again.
    return {
      ok: false,
      error: {
        code: "ses_unavailable",
        message: "The test outbox could not save the email. Try again later.",
        retryable: true,
        maybeSent: false,
      },
    };
  }
  return { ok: true, sesMessageId: `test-${input.messageId}` };
}

// Reads one saved email, or null when there is none or the ID is not valid.
export async function readFromTestOutbox(
  bucket: OutboxBucket,
  messageId: string,
): Promise<string | null> {
  if (!MESSAGE_ID.test(messageId)) return null;
  const object = await bucket.get(keyOf(messageId));
  return object === null ? null : object.text();
}
