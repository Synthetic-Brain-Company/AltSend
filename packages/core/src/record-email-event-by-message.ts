import { type Db, eq, messages } from "@altsend/db";
import { type RecordEmailEventResult, recordEmailEvent } from "./record-email-event.js";
import type { SesEventJob } from "./ses-event-job.js";
import type { SoftBounceRule } from "./soft-bounce-rule.js";

// SES gives us only our message ID. This finds the account that owns it, then saves the event
// with `recordEmailEvent`, which checks again that the message is in that account (D-037).
//
// This is the one read of a message that is not scoped by account. It is safe because the ID is
// unique across all accounts, the answer is used only inside this function, and nothing from the
// event decides which account is used. A message that does not exist is `message_not_found`.
export async function recordEmailEventByMessageId(
  db: Db,
  job: SesEventJob,
  softBounceRule?: SoftBounceRule | null,
): Promise<RecordEmailEventResult> {
  const [owner] = await db
    .select({ accountId: messages.accountId })
    .from(messages)
    .where(eq(messages.id, job.messageId));
  if (!owner) {
    return {
      ok: false,
      error: {
        code: "message_not_found",
        message: "We have no message with this ID.",
        field: "messageId",
      },
    };
  }
  return recordEmailEvent(db, {
    accountId: owner.accountId,
    messageId: job.messageId,
    type: job.type,
    sourceEventId: job.sourceEventId,
    occurredAt: new Date(job.occurredAt),
    softBounceRule,
  });
}
