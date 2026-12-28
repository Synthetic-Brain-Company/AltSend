import type { SesEventJob } from "@altsend/core";
import { MESSAGE_ID_TAG } from "@altsend/email";
import { z } from "zod";

// What the edge Worker does with one request from EventBridge (D-037). The order matters:
//   1. check the method
//   2. check the key, before the body is read
//   3. read the body, with a size limit
//   4. read the news, and put one small job on the queue
//   5. answer at once. Nothing here waits for the database.
//
// It never logs, and no answer or job holds an address, a subject or text from SES.
// EventBridge tries again when the answer is not a 2xx, so a 503 means "send it again".

// The header that the EventBridge connection sets. It is the only check that the news is from
// our own EventBridge rule, so the secret must be long and random.
export const KEY_HEADER = "x-api-key";

export type EdgeErrorCode =
  | "method_not_allowed"
  | "unauthorized"
  | "request_too_large"
  | "invalid_request"
  | "queue_unavailable";

const STATUS: Record<EdgeErrorCode, number> = {
  method_not_allowed: 405,
  unauthorized: 401,
  request_too_large: 413,
  invalid_request: 400,
  queue_unavailable: 503,
};

const MESSAGES: Record<EdgeErrorCode, string> = {
  method_not_allowed: "Use POST.",
  unauthorized: "The key is missing or wrong.",
  request_too_large: "The request is too large.",
  invalid_request: "The request is not a valid SES event.",
  queue_unavailable: "The queue is not available. Send the event again.",
};

// One line per request, with counts only. It names no message, account or address.
export type EventOutcome =
  | { outcome: "queued"; type: SesEventJob["type"] }
  | { outcome: "ignored"; reason: "event_type" | "no_message_id" }
  | { outcome: "rejected"; code: EdgeErrorCode };

export type SesEventDeps = {
  secret: string;
  maxBytes: number;
  enqueue: (job: SesEventJob) => Promise<void>;
  report: (outcome: EventOutcome) => void;
};

function reject(deps: SesEventDeps, code: EdgeErrorCode, field?: string): Response {
  deps.report({ outcome: "rejected", code });
  return Response.json(
    { error: { code, message: MESSAGES[code], ...(field === undefined ? {} : { field }) } },
    { status: STATUS[code] },
  );
}

const ID = /^[A-Za-z0-9_]{1,64}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// The parts of the EventBridge event that we need. The rest is ignored, never read.
const SesEvent = z.looseObject({
  id: z.string().min(1).max(200),
  source: z.literal("aws.ses"),
  time: z.string().regex(ISO_TIME),
  detail: z.looseObject({
    eventType: z.string(),
    mail: z.looseObject({ tags: z.record(z.string(), z.array(z.string())).optional() }).optional(),
    bounce: z.looseObject({ bounceType: z.string() }).optional(),
  }),
});

// A hash of both sides, then a compare that does not stop at the first different byte, so the
// time of the answer says nothing about the key.
async function sameKey(given: string | null, secret: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given ?? "")),
    crypto.subtle.digest("SHA-256", encoder.encode(secret)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let difference = given === null ? 1 : 0;
  for (let i = 0; i < left.length; i += 1) difference |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return difference === 0;
}

type ReadResult = { ok: true; text: string } | { ok: false };

// Reads the body, and stops as soon as it passes the limit. A body that lies about its size is
// stopped too, because the bytes are counted as they arrive.
async function readLimitedText(request: Request, limit: number): Promise<ReadResult> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) return { ok: false };
  if (request.body === null) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return { ok: false };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

// SES says "Permanent" for a bounce that will not work later. "Transient" is a full mailbox or a
// busy server. "Undetermined" is treated as soft: a block on an address needs a clear reason
// (D-037 question 2).
function bounceType(value: string): "hard_bounce" | "soft_bounce" | null {
  if (value === "Permanent") return "hard_bounce";
  if (value === "Transient" || value === "Undetermined") return "soft_bounce";
  return null;
}

export async function handleSesEvent(request: Request, deps: SesEventDeps): Promise<Response> {
  if (request.method !== "POST") return reject(deps, "method_not_allowed");

  if (!(await sameKey(request.headers.get(KEY_HEADER), deps.secret))) {
    return reject(deps, "unauthorized");
  }

  const read = await readLimitedText(request, deps.maxBytes);
  if (!read.ok) return reject(deps, "request_too_large");

  let json: unknown;
  try {
    json = JSON.parse(read.text);
  } catch {
    return reject(deps, "invalid_request");
  }
  const parsed = SesEvent.safeParse(json);
  if (!parsed.success) return reject(deps, "invalid_request");
  const event = parsed.data;

  // Only these change what we know about an email. Sends, opens, clicks and the rest are answered
  // and dropped (D-037). An open or click needs its own rule (D-012). A reject and a delay are
  // news we keep (D-055). "Rendering Failure" is dropped: it comes only from SES templates, and we
  // send our own finished mail.
  let type: SesEventJob["type"] | null;
  switch (event.detail.eventType) {
    case "Delivery":
      type = "delivered";
      break;
    case "Complaint":
      type = "complaint";
      break;
    case "Reject":
      type = "reject";
      break;
    case "DeliveryDelay":
      type = "delivery_delay";
      break;
    case "Bounce":
      type = event.detail.bounce === undefined ? null : bounceType(event.detail.bounce.bounceType);
      if (type === null) return reject(deps, "invalid_request", "detail.bounce.bounceType");
      break;
    default:
      deps.report({ outcome: "ignored", reason: "event_type" });
      return Response.json({ status: "ignored" });
  }

  // Our message ID comes back as a tag (D-010). Mail that we did not tag is not ours to track.
  const messageId = event.detail.mail?.tags?.[MESSAGE_ID_TAG]?.[0];
  if (messageId === undefined || !ID.test(messageId)) {
    deps.report({ outcome: "ignored", reason: "no_message_id" });
    return Response.json({ status: "ignored" });
  }

  const job: SesEventJob = {
    messageId,
    type,
    // From what happened, not from the key of this delivery. EventBridge may send the same news
    // again with another key, and it must still be one event.
    sourceEventId: `ses:${type}:${messageId}`,
    occurredAt: event.time,
  };
  try {
    await deps.enqueue(job);
  } catch {
    return reject(deps, "queue_unavailable");
  }
  deps.report({ outcome: "queued", type });
  return Response.json({ status: "queued" });
}
