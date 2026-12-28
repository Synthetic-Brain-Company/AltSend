import type { EmailEventType } from "./record-email-event.js";

// What the edge Worker puts on the SES events queue, and what the pipeline Worker reads (D-037).
// It is IDs, a type and a time. It never holds an address, a subject, a body or text from SES.
export type SesEventJob = {
  // Our message ID. It comes back from SES as the `message_id` tag.
  messageId: string;
  type: EmailEventType;
  // The key that makes a repeat of the same news one event (see `recordEmailEvent`).
  sourceEventId: string;
  // ISO 8601, as the source gave it.
  occurredAt: string;
};

const ID = /^[A-Za-z0-9_]{1,64}$/;
const TYPES: readonly EmailEventType[] = [
  "delivered",
  "hard_bounce",
  "soft_bounce",
  "complaint",
  "reject",
  "delivery_delay",
];
const MAX_SOURCE_EVENT_ID_LENGTH = 200;
// A date and a time with a zone, such as 2026-12-23T12:00:00Z or 2026-12-23T12:00:00.123+00:00.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// Returns the job, or null when the body is not a valid job. A body that is not valid can never
// work, so the caller drops it.
export function parseSesEventJob(body: unknown): SesEventJob | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { messageId, type, sourceEventId, occurredAt } = body as Record<string, unknown>;
  if (typeof messageId !== "string" || !ID.test(messageId)) return null;
  if (typeof type !== "string" || !TYPES.includes(type as EmailEventType)) return null;
  if (
    typeof sourceEventId !== "string" ||
    sourceEventId.trim() === "" ||
    sourceEventId.length > MAX_SOURCE_EVENT_ID_LENGTH
  ) {
    return null;
  }
  if (
    typeof occurredAt !== "string" ||
    !ISO_TIME.test(occurredAt) ||
    Number.isNaN(new Date(occurredAt).getTime())
  ) {
    return null;
  }
  return { messageId, type: type as EmailEventType, sourceEventId, occurredAt };
}
