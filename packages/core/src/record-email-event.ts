import {
  activityLogEntries,
  and,
  contacts,
  type Db,
  emailEvents,
  eq,
  inArray,
  messages,
} from "@altsend/db";
import type { ServiceError } from "./send-transactional.js";
import { reachedSoftBounceLimit, type SoftBounceRule } from "./soft-bounce-rule.js";
import { suppressAddress } from "./suppress-address.js";

export type EmailEventType =
  | "delivered"
  | "hard_bounce"
  | "soft_bounce"
  | "complaint"
  // SES took the email, then refused to send it (for example, it found a virus). D-055.
  | "reject"
  // SES could not deliver yet and will try again. It is news only. D-055.
  | "delivery_delay";

export type RecordEmailEventInput = {
  accountId: string;
  // Our message ID (msg_...). It comes back from SES as a tag.
  messageId: string;
  type: EmailEventType;
  // The key the source gave this event. The same key twice in one account is one event.
  sourceEventId: string;
  occurredAt: Date;
  // The soft-bounce rule (D-135), or null or missing when it is off. When a soft bounce makes a
  // run long enough, the address is blocked for marketing mail.
  softBounceRule?: SoftBounceRule | null | undefined;
};

export type RecordEmailEventResult =
  { ok: true; eventId: string; duplicate: boolean } | { ok: false; error: ServiceError };

type MessageStatus = "queued" | "sent" | "delivered" | "bounced" | "complained" | "failed";

// A later event can arrive first, so a status only moves up. A late "delivered" cannot undo
// a bounce, and a complaint is the last word. "failed" is lowest: an event is real news.
const STATUS_RANK: Record<MessageStatus, number> = {
  failed: 0,
  queued: 1,
  sent: 2,
  delivered: 3,
  bounced: 4,
  complained: 5,
};

const STATUS_FOR_EVENT: Partial<Record<EmailEventType, MessageStatus>> = {
  delivered: "delivered",
  hard_bounce: "bounced",
  complaint: "complained",
};

// What an email says when SES took it and then refused to send it (D-055). It is not the code for
// an SES answer at send time (`ses_rejected`), so the two can be told apart.
export const REJECT_FAILURE_CODE = "ses_reject_event";

const MAX_SOURCE_EVENT_ID_LENGTH = 200;

// Saves one delivery, bounce, complaint, reject or delay event. Safe to call again with the same
// event.
//
// - A hard bounce or a complaint suppresses the address at once. A soft bounce does not
//   (D-012). The suppression runs first and runs again on a repeat, so an event that
//   was cut off half way still ends with the address suppressed.
// - A run of soft bounces blocks marketing mail to the address, when the soft-bounce rule is on
//   (D-135). It is checked after the event is saved, and again on a repeat of the same event, so
//   an event that was cut off half way still ends with the address blocked.
// - The message status only moves up (see STATUS_RANK). One case goes the other way: a reject
//   moves an email that is still `queued` or `sent` to `failed`, with the failure code
//   `ses_reject_event`. SES never rejects and delivers the same email, so nothing real is undone.
//   A reject does not suppress the address: the address did nothing wrong (D-055).
// - A delay is saved and changes nothing else.
// - The event is saved once per `sourceEventId`, also when five arrive at once.
// - The activity log names rows by ID and never holds an address.
//
// Not done here yet: checking that the event is really from SES. The edge Worker verifies
// it before this is called.
export async function recordEmailEvent(
  db: Db,
  input: RecordEmailEventInput,
): Promise<RecordEmailEventResult> {
  const { accountId, messageId, type, sourceEventId, occurredAt, softBounceRule } = input;

  if (
    sourceEventId.trim() === "" ||
    sourceEventId.length > MAX_SOURCE_EVENT_ID_LENGTH ||
    Number.isNaN(occurredAt.getTime())
  ) {
    return {
      ok: false,
      error: {
        code: "invalid_event",
        message: "The event has no key, or the key or time is not valid. Check the event.",
        field: sourceEventId.trim() === "" ? "sourceEventId" : "occurredAt",
      },
    };
  }

  // The recipient comes from our own contact row, never from the event.
  const [found] = await db
    .select({ email: contacts.email, contactId: contacts.id })
    .from(messages)
    .innerJoin(
      contacts,
      and(eq(contacts.accountId, messages.accountId), eq(contacts.id, messages.contactId)),
    )
    .where(and(eq(messages.accountId, accountId), eq(messages.id, messageId)));
  if (!found) {
    return {
      ok: false,
      error: {
        code: "message_not_found",
        message: "We have no message with this ID in this account.",
        field: "messageId",
      },
    };
  }

  if (type === "hard_bounce" || type === "complaint") {
    const suppressed = await suppressAddress(db, {
      accountId,
      actor: { type: "system" },
      email: found.email,
      reason: type === "hard_bounce" ? "bounce" : "complaint",
    });
    // Our own stored address is always valid. If this fails, stop and let the caller retry.
    if (!suppressed.ok) throw new Error("Suppression failed for a stored address.");
  }

  const recorded = await db.transaction(async (tx): Promise<RecordEmailEventResult> => {
    const [created] = await tx
      .insert(emailEvents)
      .values({ accountId, messageId, type, sourceEventId, occurredAt })
      .onConflictDoNothing()
      .returning({ id: emailEvents.id });

    if (!created) {
      const [existing] = await tx
        .select({ id: emailEvents.id })
        .from(emailEvents)
        .where(
          and(eq(emailEvents.accountId, accountId), eq(emailEvents.sourceEventId, sourceEventId)),
        );
      if (!existing) throw new Error("Event was not saved.");
      return { ok: true, eventId: existing.id, duplicate: true };
    }

    if (type === "reject") {
      await tx
        .update(messages)
        .set({ status: "failed", failureCode: REJECT_FAILURE_CODE })
        .where(
          and(
            eq(messages.accountId, accountId),
            eq(messages.id, messageId),
            inArray(messages.status, ["queued", "sent"]),
          ),
        );
    }

    const status = STATUS_FOR_EVENT[type];
    if (status !== undefined) {
      // Only move up. The check is in the statement, so two events at once cannot undo each other.
      const lowerStatuses = (Object.keys(STATUS_RANK) as MessageStatus[]).filter(
        (s) => STATUS_RANK[s] < STATUS_RANK[status],
      );
      await tx
        .update(messages)
        .set({ status })
        .where(
          and(
            eq(messages.accountId, accountId),
            eq(messages.id, messageId),
            inArray(messages.status, lowerStatuses),
          ),
        );
    }

    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "system",
      actorId: null,
      action: `email.${type}`,
      targetType: "message",
      targetId: messageId,
    });

    return { ok: true, eventId: created.id, duplicate: false };
  });

  // After the event is saved, so it counts itself. A repeat checks again: the first try may have
  // stopped before this step.
  if (recorded.ok && type === "soft_bounce" && softBounceRule) {
    const reached = await reachedSoftBounceLimit(db, {
      accountId,
      contactId: found.contactId,
      at: occurredAt,
      rule: softBounceRule,
    });
    if (reached) {
      const suppressed = await suppressAddress(db, {
        accountId,
        actor: { type: "system" },
        email: found.email,
        reason: "soft_bounce",
      });
      if (!suppressed.ok) throw new Error("Suppression failed for a stored address.");
    }
  }
  return recorded;
}
