import { type Db, emailEvents, eq, messages } from "@altsend/db";
import { isLikelyMachine, type MachineActivityConfig } from "@altsend/safeguards";
import type { ServiceError } from "./send-transactional.js";

// Saves one open or one click on a marketing email (D-136). The route that receives the link has
// already checked the signature, so the message ID is ours.
//
// An open or a click changes nothing about the email, the contact or the account. It adds one event
// and nothing else: it never suppresses, bills, pauses or sends. A fake open (Apple Mail Privacy
// Protection, a link scanner) says nothing about a person, so an event that looks like a program is
// marked `likelyMachine` and is still saved (CLAUDE.md, "Gotchas"). Nothing may act on any open or
// click, real or not. A scan test checks that.
//
// The log is not written. An open is not a change made by a person, an agent or a key, and one
// email can be opened many times.
export type RecordEngagementInput = {
  messageId: string;
  type: "opened" | "clicked";
  // When we saw it.
  at: Date;
  userAgent: string | null;
  network: string | null;
  // For a click: tells one address in the email from another. Empty for an open.
  linkKey?: string | undefined;
  machine: MachineActivityConfig;
};

export type RecordEngagementResult =
  { ok: true; recorded: boolean; likelyMachine: boolean } | { ok: false; error: ServiceError };

const HOUR_MS = 60 * 60 * 1000;

// This is the one read of a message that is not scoped by account, like `recordEmailEventByMessageId`.
// It is safe because the ID is unique across all accounts and signed, and the account that it finds
// is used only to save the event in that account.
//
// The same person opening the same email many times in one hour is one event, so a page that is
// reloaded, or a program that fetches again, cannot fill the table. A person and a program in the
// same hour are two events.
export async function recordEngagement(
  db: Db,
  input: RecordEngagementInput,
): Promise<RecordEngagementResult> {
  const [message] = await db
    .select({ accountId: messages.accountId, stream: messages.stream, sentAt: messages.sentAt })
    .from(messages)
    .where(eq(messages.id, input.messageId));
  // Only a marketing email carries tracking. Anything else is not one of ours to track.
  if (message?.stream !== "marketing") {
    return {
      ok: false,
      error: {
        code: "message_not_found",
        message: "We have no message with this ID.",
        field: "messageId",
      },
    };
  }
  const secondsSinceSent =
    message.sentAt === null ? null : (input.at.getTime() - message.sentAt.getTime()) / 1000;
  const likelyMachine = isLikelyMachine(
    { userAgent: input.userAgent, network: input.network, secondsSinceSent },
    input.machine,
  );
  const hour = Math.floor(input.at.getTime() / HOUR_MS);
  const sourceEventId = [
    "engage",
    input.type,
    input.messageId,
    input.linkKey ?? "-",
    likelyMachine ? "machine" : "person",
    hour,
  ].join(":");
  const created = await db
    .insert(emailEvents)
    .values({
      accountId: message.accountId,
      messageId: input.messageId,
      type: input.type,
      sourceEventId,
      occurredAt: input.at,
      likelyMachine,
    })
    .onConflictDoNothing()
    .returning({ id: emailEvents.id });
  return { ok: true, recorded: created.length > 0, likelyMachine };
}
