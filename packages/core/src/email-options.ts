import { normalizeEmail } from "./email.js";
import type { ServiceError } from "./send-transactional.js";

// The options that a transactional email may carry besides its words (D-134): where a reply goes,
// and tags that group emails. Both are checked here, once, for every door.

// At most this many tags on one email, each at most this long. The database holds the count too.
export const MAX_TAGS = 5;
export const MAX_TAG_LENGTH = 40;
// A tag is a short word: letters, digits and `_`, `-`, `.`, starting with a letter or a digit. It
// never holds a space, an address or any text of a person. The same rule is used for a filter.
export const TAG = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export type OptionCheck<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

// Checks the reply-to address: one plain address, as for `to` (no name, no line break). It is
// saved in lower case. An address on a free-mailbox domain is fine here, because a reply-to is not
// a sender. A suppressed address is fine too: a reply-to is never mailed.
export function checkReplyTo(value: string): OptionCheck<string> {
  const address = normalizeEmail(value);
  if (address === null) {
    return {
      ok: false,
      error: {
        code: "invalid_reply_to",
        message:
          "The reply-to is not a valid email address. Send one plain address, such as help@example.com.",
        field: "replyTo",
      },
    };
  }
  return { ok: true, value: address };
}

// Checks a list of tags. Each is 1 to 40 characters of the allowed set. A tag that comes twice is
// kept once, in the order given. The error names the field, never the tag.
export function checkTags(values: readonly string[]): OptionCheck<string[]> {
  const kept: string[] = [];
  for (const raw of values) {
    if (raw.length === 0 || raw.length > MAX_TAG_LENGTH || !TAG.test(raw)) {
      return {
        ok: false,
        error: {
          code: "invalid_tags",
          message: `A tag must be 1 to ${MAX_TAG_LENGTH} characters: letters, digits, "_", "-" and ".", starting with a letter or a digit.`,
          field: "tags",
        },
      };
    }
    if (!kept.includes(raw)) kept.push(raw);
  }
  if (kept.length > MAX_TAGS) {
    return {
      ok: false,
      error: {
        code: "invalid_tags",
        message: `An email can have at most ${MAX_TAGS} tags. Send fewer.`,
        field: "tags",
      },
    };
  }
  return { ok: true, value: kept };
}
