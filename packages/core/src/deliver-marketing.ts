import {
  and,
  broadcasts,
  contacts,
  type Db,
  domains,
  eq,
  isNull,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { buildRawMime } from "@altsend/email";
import { checkSenderDomain } from "@altsend/safeguards";
import { finishBroadcastOfMessage } from "./broadcast-results.js";
import {
  claimAndSend,
  type DeliverMessageConfig,
  type DeliverMessageDeps,
  type DeliverMessageInput,
  type DeliverMessageResult,
  failBeforeSend,
} from "./deliver-message.js";
import { domainOf } from "./email.js";
import { loadSenderDomainConfig } from "./load-sender-domain-config.js";
import { contactValues, fillWords } from "./personalize.js";

// The queue job for one marketing email (D-106). It runs when the marketing queue hands over a
// message ID that a broadcast send saved (D-105). The steps are the same as in `deliverMessage`,
// and the last ones are the same code (`claimAndSend`). What differs, and why:
//
//   - A broadcast that was cancelled sends nothing more (D-115).
//   - The words come from the broadcast row in Postgres. A marketing email has no body in R2.
//     The placeholders in them are filled here, from the details of the one contact that this
//     email goes to (D-125). The broadcast keeps its placeholders, so a retry builds the same email.
//   - Marketing goes only to a person who still has a stored opt-in. Any suppression stops it,
//     the ones for all mail and the ones for marketing only (an unsubscribe). The check runs again
//     here, because a person can unsubscribe, bounce or complain after the send saved the email.
//   - Every email has a one-click unsubscribe link and the two List-Unsubscribe headers. The mail
//     builder refuses a marketing email without them.
//   - Only the pause of the marketing stream holds it. A transactional pause never does, and a
//     marketing pause never holds a transactional email (CLAUDE.md, rule 3).
//   - The limiter slot is for the marketing stream. It has the daily cap for marketing (D-029).
//   - A SES block pauses the marketing stream.
//
// It never calls SES, the queue, the limiter or the secret itself. They come in through `deps`.
// It never logs. No result or log row holds an address or a body.

export type DeliverMarketingDeps = Pick<DeliverMessageDeps, "now" | "takeSlot" | "send"> & {
  // The one-click unsubscribe link for this message. The same message always gets the same link.
  unsubscribeUrl: (messageId: string) => Promise<string>;
  // Adds open and click tracking to the HTML of one email (D-136). Missing means no tracking, which
  // is the default. It runs before the unsubscribe footer is added, so that link is never wrapped.
  trackHtml?: ((messageId: string, html: string) => Promise<string>) | undefined;
};

export async function deliverMarketingMessage(
  db: Db,
  deps: DeliverMarketingDeps,
  config: DeliverMessageConfig,
  input: DeliverMessageInput,
): Promise<DeliverMessageResult> {
  const result = await deliverOne(db, deps, config, input);
  // An email that reached its end can be the last one of its broadcast (D-107). A repeat job for an
  // email that is not queued any more does the same, so a broadcast that a failed call left open
  // is finished by the next job that touches it. A held email (`retry`) is still queued, so it
  // never finishes anything.
  const ended =
    result.outcome === "sent" ||
    result.outcome === "failed" ||
    (result.outcome === "skipped" && result.reason === "not_queued");
  if (ended) await finishBroadcastOfMessage(db, input);
  return result;
}

async function deliverOne(
  db: Db,
  deps: DeliverMarketingDeps,
  config: DeliverMessageConfig,
  input: DeliverMessageInput,
): Promise<DeliverMessageResult> {
  const { accountId, messageId } = input;

  // Another account's message looks the same as one that does not exist.
  const [stored] = await db
    .select({
      status: messages.status,
      stream: messages.stream,
      sendingStartedAt: messages.sendingStartedAt,
      fromAddress: messages.fromAddress,
      fromName: messages.fromName,
      subject: messages.subject,
      to: contacts.email,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      attributes: contacts.attributes,
      subscriptionStatus: contacts.subscriptionStatus,
      domainStatus: domains.status,
      bodyText: broadcasts.bodyText,
      bodyHtml: broadcasts.bodyHtml,
      broadcastStatus: broadcasts.status,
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
    .innerJoin(
      broadcasts,
      and(eq(broadcasts.accountId, messages.accountId), eq(broadcasts.id, messages.broadcastId)),
    )
    .where(and(eq(messages.accountId, accountId), eq(messages.id, messageId)));
  if (!stored) return { outcome: "skipped", reason: "not_found" };
  // From here, the subject and the words of `row` are the ones for this contact. When tracking is
  // on (D-136), the HTML has its links and its picture added here, before the builder adds the
  // unsubscribe footer, so the unsubscribe link is never wrapped.
  const filled = {
    ...stored,
    ...fillWords(
      { subject: stored.subject, bodyText: stored.bodyText, bodyHtml: stored.bodyHtml },
      contactValues({
        email: stored.to,
        firstName: stored.firstName,
        lastName: stored.lastName,
        attributes: stored.attributes,
      }),
    ),
  };
  const row =
    deps.trackHtml === undefined || filled.bodyHtml === null
      ? filled
      : { ...filled, bodyHtml: await deps.trackHtml(messageId, filled.bodyHtml) };
  if (row.status !== "queued") return { outcome: "skipped", reason: "not_queued" };
  if (row.sendingStartedAt !== null) return { outcome: "skipped", reason: "already_started" };
  if (row.stream !== "marketing") return { outcome: "skipped", reason: "unsupported_stream" };

  // A broadcast that a key cancelled sends nothing more (D-115). The cancel already failed the
  // emails that were waiting. This catches one that came back from a hold after it.
  if (row.broadcastStatus === "cancelled") return failBeforeSend(db, input, "broadcast_cancelled");

  // Any suppression stops marketing: a bounce, a complaint, a manual one and an unsubscribe.
  const [suppressed] = await db
    .select({ id: suppressions.id })
    .from(suppressions)
    .where(and(eq(suppressions.accountId, accountId), eq(suppressions.email, row.to)));
  if (suppressed) return failBeforeSend(db, input, "recipient_suppressed");

  // Marketing goes only to a person with a stored opt-in (CLAUDE.md, rule 4).
  if (row.subscriptionStatus !== "subscribed") {
    return failBeforeSend(db, input, "recipient_not_subscribed");
  }

  if (row.domainStatus !== "verified") {
    return failBeforeSend(db, input, "sender_domain_not_verified");
  }

  // The list can change after the email was saved, so it is checked again.
  const senderConfig = await loadSenderDomainConfig(db);
  if (!checkSenderDomain(domainOf(row.fromAddress), senderConfig).ok) {
    return failBeforeSend(db, input, "sender_domain_not_allowed");
  }

  // Only this stream's own pause holds it. A transactional pause never does.
  const [paused] = await db
    .select({ id: streamPauses.id })
    .from(streamPauses)
    .where(
      and(
        eq(streamPauses.accountId, accountId),
        eq(streamPauses.stream, "marketing"),
        isNull(streamPauses.liftedAt),
      ),
    );
  if (paused) {
    return { outcome: "retry", reason: "stream_paused", retryAfterMs: config.pausedRetryAfterMs };
  }

  const built = buildRawMime({
    messageId,
    stream: "marketing",
    from: row.fromAddress,
    fromName: row.fromName ?? undefined,
    to: row.to,
    subject: row.subject,
    text: row.bodyText,
    html: row.bodyHtml ?? undefined,
    date: deps.now(),
    unsubscribe: { url: await deps.unsubscribeUrl(messageId) },
  });
  if (!built.ok) return failBeforeSend(db, input, `mime_${built.error.code}`);

  return claimAndSend(db, deps, config, input, "marketing", built.mime);
}
