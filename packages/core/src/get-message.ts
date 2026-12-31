import { and, asc, contacts, type Db, emailEvents, eq, inArray, messages } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import type { ServiceError } from "./send-transactional.js";

// The most events one answer holds. One email has a few. The cap keeps an answer small, even for
// an email with a long run of soft bounces.
const MAX_EVENTS = 100;
// The news from SES. An open or a click is not in the list of one email (D-136).
const DELIVERY_EVENT_TYPES = [
  "delivered",
  "hard_bounce",
  "soft_bounce",
  "complaint",
  "reject",
  "delivery_delay",
] as const;

// What a customer may see about one email (D-054). It holds no body: the body is in R2 and is not
// given back (D-031).
export type MessageView = {
  id: string;
  stream: "transactional" | "marketing";
  status: "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";
  // The address the email was sent from, and the name people saw, or null when there was none.
  from: string;
  fromName: string | null;
  // Where a reply goes, or null when it goes to the from address (D-134).
  replyTo: string | null;
  // The tags the sender gave (D-134). An empty list when there were none.
  tags: string[];
  to: string;
  subject: string;
  createdAt: Date;
  // When SES took the email. Null until then.
  sentAt: Date | null;
  // A short code for why the email failed, such as `recipient_suppressed`. Null when it did not.
  failureCode: string | null;
  // The broadcast that this email belongs to (D-119), or null for a transactional email.
  broadcastId: string | null;
  // What SES told us about it, oldest first.
  events: { type: string; occurredAt: Date }[];
};

export type GetMessageResult =
  { ok: true; message: MessageView } | { ok: false; error: ServiceError };

// Reads one email of the caller's account (D-054). It checks the `emails:read` scope, and the
// account comes from the caller, so a key can only read its own account's emails. Another
// account's email gets the same answer as an email that does not exist: `message_not_found`.
// Reading is not written to the activity log. The log holds changes, and no row changes here.
export async function getMessageAs(
  db: Db,
  caller: KeyCaller,
  input: { messageId: string },
): Promise<GetMessageResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }

  const { accountId } = caller;
  const [row] = await db
    .select({
      id: messages.id,
      stream: messages.stream,
      status: messages.status,
      from: messages.fromAddress,
      fromName: messages.fromName,
      replyTo: messages.replyTo,
      tags: messages.tags,
      to: contacts.email,
      subject: messages.subject,
      createdAt: messages.createdAt,
      sentAt: messages.sentAt,
      failureCode: messages.failureCode,
      broadcastId: messages.broadcastId,
    })
    .from(messages)
    .innerJoin(
      contacts,
      and(eq(contacts.accountId, messages.accountId), eq(contacts.id, messages.contactId)),
    )
    .where(and(eq(messages.accountId, accountId), eq(messages.id, input.messageId)));
  if (!row) {
    return {
      ok: false,
      error: {
        code: "message_not_found",
        message: "No email with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }

  const events = await db
    .select({ type: emailEvents.type, occurredAt: emailEvents.occurredAt })
    .from(emailEvents)
    .where(
      and(
        eq(emailEvents.accountId, accountId),
        eq(emailEvents.messageId, row.id),
        // What SES told us. An open or a click is read with the event search (D-136).
        inArray(emailEvents.type, DELIVERY_EVENT_TYPES),
      ),
    )
    .orderBy(asc(emailEvents.occurredAt))
    .limit(MAX_EVENTS);

  return { ok: true, message: { ...row, events } };
}
