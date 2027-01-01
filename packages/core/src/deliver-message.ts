import {
  activityLogEntries,
  and,
  contacts,
  type Db,
  domains,
  eq,
  isNull,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { buildRawMime, type MimeError, type SendRawEmailResult } from "@altsend/email";
import { checkSenderDomain } from "@altsend/safeguards";
import type { MessageBody } from "./body-store.js";
import { domainOf } from "./email.js";
import { loadSenderDomainConfig } from "./load-sender-domain-config.js";
import { pauseStream } from "./pause-stream.js";

// The queue job for one email. It runs when the queue hands over a message ID (D-030).
//
// The order of the steps matters:
//   1. read the row, and stop if it is not a queued message nobody has started
//   2. checks that can stop it: a suppressed address, an unverified domain, a free-mailbox
//      sender, and this stream's own pause. Nothing else stops transactional mail.
//   3. read the body and build the email
//   4. ask the send limiter for a slot
//   5. claim the message. Exactly one worker can win the claim.
//   6. send to SES, and record what happened
//
// The slot comes before the claim, so a held send writes nothing to Postgres. A slot is
// lost only when two workers got the same message, which is rare and costs one slot.
//
// Each email is sent at most once. The claim is saved before the call to SES. When the answer
// from SES is lost (a dropped connection, a server error, a crash), the job does not send
// again, because SES might have taken the email. The message is marked failed with the code
// `outcome_unknown`, and a later delivery event can still move it up to delivered.
// A crash leaves the claim in place. The sweep (D-036) fails such a message after a wait.
//
// It never calls SES, the queue, R2 or the limiter itself. All four come in through `deps`,
// so tests never call them. It never logs. No result or log row holds an address or a body.
//
// Only transactional mail is handled here. A marketing message is skipped untouched.
//
// An SES block (D-053). Some SES errors say that the whole sending account cannot send, for
// example `AccountSuspendedException`. Which names count is a setting (`sesBlockErrorTypes`). When
// SES answers with one of them, the email was not taken, so it is not failed. The claim is given
// back, the stream is paused with the reason `ses_block`, and the job is held like any job on a
// paused stream. It goes out once a person lifts the pause (D-052). Without this rule, every email
// would fail for good while the account is blocked.

type Stream = "transactional" | "marketing";

// The answer of the send limiter (D-029).
export type SendSlotAnswer =
  | { allowed: true }
  | {
      allowed: false;
      reason: "rate" | "marketing_daily_cap" | "marketing_account_cap";
      retryAfterMs: number;
    };

export type DeliverMessageDeps = {
  now: () => Date;
  // The body is not in Postgres (D-005). Return null when there is none.
  loadBody: (ref: { accountId: string; messageId: string }) => Promise<MessageBody | null>;
  takeSlot: (stream: Stream) => Promise<SendSlotAnswer>;
  // Sends one raw email to SES. This is `sendRawEmail` with its settings filled in.
  send: (input: { mime: string; messageId: string }) => Promise<SendRawEmailResult>;
};

export type DeliverMessageConfig = {
  // How long the queue waits before it tries again when the stream is paused.
  pausedRetryAfterMs: number;
  // How long the queue waits before it tries again when SES says to slow down.
  sesRetryAfterMs: number;
  // SES error names that say the whole sending account cannot send, for example
  // `AccountSuspendedException` (D-018 item 7, D-053). Empty or missing means none. The queue
  // Worker requires the setting, so a missing one cannot go unnoticed in production.
  sesBlockErrorTypes?: readonly string[];
};

// A plain error name, as the SES client keeps it. Nothing else can match.
const ERROR_TYPE_NAME = /^[A-Za-z]{1,80}$/;

export type DeliverMessageInput = { accountId: string; messageId: string };

export type DeliveryFailureCode =
  | "recipient_suppressed"
  | "recipient_not_subscribed"
  | "broadcast_cancelled"
  | "sender_domain_not_verified"
  | "sender_domain_not_allowed"
  | "body_missing"
  | `mime_${MimeError["code"]}`
  | "ses_invalid_request"
  | "ses_rejected"
  | "outcome_unknown";

export type RetryReason =
  | "rate"
  | "marketing_daily_cap"
  | "marketing_account_cap"
  | "stream_paused"
  | "ses_throttled"
  | "ses_auth";

export type SkipReason = "not_found" | "not_queued" | "already_started" | "unsupported_stream";

export type DeliverMessageResult =
  // SES took the email.
  | { outcome: "sent"; sesMessageId: string }
  // Nothing was sent and nothing is lost. The queue must try again after `retryAfterMs`.
  | { outcome: "retry"; reason: RetryReason; retryAfterMs: number }
  // The message is now "failed". The queue must not try again.
  | { outcome: "failed"; code: DeliveryFailureCode }
  // Nothing was done. The queue must not try again.
  | { outcome: "skipped"; reason: SkipReason };

// An SES error that means "SES did not take this email, and sending it again will not help".
// Any other error here is not clear, so it counts as an unknown outcome.
function failureCodeFor(error: { code: string }): DeliveryFailureCode {
  switch (error.code) {
    case "ses_invalid_request":
    case "ses_rejected":
      return error.code;
    default:
      return "outcome_unknown";
  }
}

export function assertDeliverMessageConfig(config: DeliverMessageConfig): void {
  const waits = {
    pausedRetryAfterMs: config.pausedRetryAfterMs,
    sesRetryAfterMs: config.sesRetryAfterMs,
  };
  for (const [name, value] of Object.entries(waits)) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error(`${name} must be a whole number above 0.`);
    }
  }
  for (const name of config.sesBlockErrorTypes ?? []) {
    if (!ERROR_TYPE_NAME.test(name)) {
      throw new Error(
        "sesBlockErrorTypes must hold plain error names, such as AccountSuspendedException.",
      );
    }
  }
}

export async function deliverMessage(
  db: Db,
  deps: DeliverMessageDeps,
  config: DeliverMessageConfig,
  input: DeliverMessageInput,
): Promise<DeliverMessageResult> {
  assertDeliverMessageConfig(config);
  const { accountId, messageId } = input;

  // Another account's message looks the same as one that does not exist.
  const [row] = await db
    .select({
      status: messages.status,
      stream: messages.stream,
      sendingStartedAt: messages.sendingStartedAt,
      fromAddress: messages.fromAddress,
      fromName: messages.fromName,
      replyTo: messages.replyTo,
      subject: messages.subject,
      to: contacts.email,
      domainStatus: domains.status,
    })
    .from(messages)
    .innerJoin(
      contacts,
      and(eq(contacts.accountId, messages.accountId), eq(contacts.id, messages.contactId)),
    )
    .innerJoin(
      domains,
      and(eq(domains.accountId, messages.accountId), eq(domains.id, messages.domainId)),
    )
    .where(and(eq(messages.accountId, accountId), eq(messages.id, messageId)));
  if (!row) return { outcome: "skipped", reason: "not_found" };
  if (row.status !== "queued") return { outcome: "skipped", reason: "not_queued" };
  if (row.sendingStartedAt !== null) return { outcome: "skipped", reason: "already_started" };
  if (row.stream !== "transactional") return { outcome: "skipped", reason: "unsupported_stream" };

  // An unsubscribe blocks marketing only, so only a suppression for all mail stops this.
  const [suppressed] = await db
    .select({ id: suppressions.id })
    .from(suppressions)
    .where(
      and(
        eq(suppressions.accountId, accountId),
        eq(suppressions.email, row.to),
        eq(suppressions.scope, "all"),
      ),
    );
  if (suppressed) return failBeforeSend(db, input, "recipient_suppressed");

  if (row.domainStatus !== "verified") {
    return failBeforeSend(db, input, "sender_domain_not_verified");
  }

  // The list can change after the message was accepted, so it is checked again.
  const senderConfig = await loadSenderDomainConfig(db);
  if (!checkSenderDomain(domainOf(row.fromAddress), senderConfig).ok) {
    return failBeforeSend(db, input, "sender_domain_not_allowed");
  }

  // Only this stream's own pause holds it. A marketing pause never does.
  const [paused] = await db
    .select({ id: streamPauses.id })
    .from(streamPauses)
    .where(
      and(
        eq(streamPauses.accountId, accountId),
        eq(streamPauses.stream, "transactional"),
        isNull(streamPauses.liftedAt),
      ),
    );
  if (paused) {
    return { outcome: "retry", reason: "stream_paused", retryAfterMs: config.pausedRetryAfterMs };
  }

  const body = await deps.loadBody({ accountId, messageId });
  if (body === null) return failBeforeSend(db, input, "body_missing");

  const built = buildRawMime({
    messageId,
    stream: "transactional",
    from: row.fromAddress,
    fromName: row.fromName ?? undefined,
    to: row.to,
    replyTo: row.replyTo ?? undefined,
    subject: row.subject,
    text: body.text,
    html: body.html,
    date: deps.now(),
  });
  if (!built.ok) return failBeforeSend(db, input, `mime_${built.error.code}`);

  return claimAndSend(db, deps, config, input, "transactional", built.mime);
}

// The last steps of a delivery, the same for both streams (D-106): ask the limiter for a slot,
// claim the message, send the raw email to SES, and record what happened. The stream decides whose
// limiter slot is taken and which stream a SES block pauses. The mime was built by the caller.
export async function claimAndSend(
  db: Db,
  deps: Pick<DeliverMessageDeps, "now" | "takeSlot" | "send">,
  config: DeliverMessageConfig,
  input: DeliverMessageInput,
  stream: Stream,
  mime: string,
): Promise<DeliverMessageResult> {
  const { accountId, messageId } = input;

  const slot = await deps.takeSlot(stream);
  if (!slot.allowed) {
    return { outcome: "retry", reason: slot.reason, retryAfterMs: slot.retryAfterMs };
  }

  // The claim. The statement itself checks that nobody else has it, so two workers cannot
  // both win, even when the queue hands the same message to both.
  const claimed = await db
    .update(messages)
    .set({ sendingStartedAt: deps.now() })
    .where(
      and(
        eq(messages.accountId, accountId),
        eq(messages.id, messageId),
        eq(messages.status, "queued"),
        isNull(messages.sendingStartedAt),
      ),
    )
    .returning({ id: messages.id });
  if (claimed.length === 0) return { outcome: "skipped", reason: "already_started" };

  // From here on, a crash leaves the claim in place, so the message is never sent again.
  const result = await deps.send({ mime, messageId });

  if (result.ok) {
    await recordSent(db, input, result.sesMessageId, deps.now());
    return { outcome: "sent", sesMessageId: result.sesMessageId };
  }

  const { error } = result;
  if (error.maybeSent) {
    // SES may have taken it. Sending again could send it twice.
    return failAfterClaim(db, input, "outcome_unknown");
  }
  if (error.code === "ses_auth") {
    // SES refused our own key. That is a mistake in our setup, not in this message, and the
    // email was not taken. Failing it would lose every email until someone fixes the key. So it
    // is held, the same as a slow-down, and goes out once the key works (D-033).
    await releaseClaim(db, input);
    return { outcome: "retry", reason: "ses_auth", retryAfterMs: config.sesRetryAfterMs };
  }
  if (error.errorType !== undefined && config.sesBlockErrorTypes?.includes(error.errorType)) {
    // SES says the whole account cannot send, and it did not take this email. Stop the stream
    // and hold the email. Nothing is failed, so nothing is lost while the block lasts (D-053).
    await releaseClaim(db, input);
    await pauseStream(db, {
      accountId,
      actor: { type: "system" },
      stream,
      reason: "ses_block",
    });
    return { outcome: "retry", reason: "stream_paused", retryAfterMs: config.pausedRetryAfterMs };
  }
  if (error.retryable) {
    // SES did not take it and said to try later. Giving the claim back lets the retry run.
    await releaseClaim(db, input);
    return { outcome: "retry", reason: "ses_throttled", retryAfterMs: config.sesRetryAfterMs };
  }
  return failAfterClaim(db, input, failureCodeFor(error));
}

// Gives the claim back, so a later try can send the message. Only a message that is still
// queued changes. Used only when SES did not take the email.
async function releaseClaim(db: Db, input: DeliverMessageInput) {
  await db
    .update(messages)
    .set({ sendingStartedAt: null })
    .where(
      and(
        eq(messages.accountId, input.accountId),
        eq(messages.id, input.messageId),
        eq(messages.status, "queued"),
      ),
    );
}

// The activity log names the message by ID. It never holds an address.
async function logActivity(
  tx: Pick<Db, "insert">,
  accountId: string,
  action: "message.sent" | "message.failed",
  messageId: string,
) {
  await tx.insert(activityLogEntries).values({
    accountId,
    actorType: "system",
    actorId: null,
    action,
    targetType: "message",
    targetId: messageId,
  });
}

// Marks a message as failed before it was claimed. Only a message nobody has started changes.
export async function failBeforeSend(
  db: Db,
  input: DeliverMessageInput,
  code: DeliveryFailureCode,
): Promise<DeliverMessageResult> {
  return db.transaction(async (tx): Promise<DeliverMessageResult> => {
    const changed = await tx
      .update(messages)
      .set({ status: "failed", failureCode: code })
      .where(
        and(
          eq(messages.accountId, input.accountId),
          eq(messages.id, input.messageId),
          eq(messages.status, "queued"),
          isNull(messages.sendingStartedAt),
        ),
      )
      .returning({ id: messages.id });
    if (changed.length === 0) return { outcome: "skipped", reason: "already_started" };
    await logActivity(tx, input.accountId, "message.failed", input.messageId);
    return { outcome: "failed", code };
  });
}

// Marks a claimed message as failed. A status that an event already moved up is not lowered.
async function failAfterClaim(
  db: Db,
  input: DeliverMessageInput,
  code: DeliveryFailureCode,
): Promise<DeliverMessageResult> {
  return db.transaction(async (tx): Promise<DeliverMessageResult> => {
    await tx
      .update(messages)
      .set({ status: "failed", failureCode: code })
      .where(
        and(
          eq(messages.accountId, input.accountId),
          eq(messages.id, input.messageId),
          eq(messages.status, "queued"),
        ),
      );
    await logActivity(tx, input.accountId, "message.failed", input.messageId);
    return { outcome: "failed", code };
  });
}

// Saves what SES told us. A delivery event can arrive before this runs, and it has already
// moved the status up. So the status only changes from "queued", but the SES ID and the time
// are always saved.
async function recordSent(db: Db, input: DeliverMessageInput, sesMessageId: string, at: Date) {
  await db.transaction(async (tx) => {
    await tx
      .update(messages)
      .set({ sentAt: at, sesMessageId })
      .where(and(eq(messages.accountId, input.accountId), eq(messages.id, input.messageId)));
    await tx
      .update(messages)
      .set({ status: "sent" })
      .where(
        and(
          eq(messages.accountId, input.accountId),
          eq(messages.id, input.messageId),
          eq(messages.status, "queued"),
        ),
      );
    await logActivity(tx, input.accountId, "message.sent", input.messageId);
  });
}
