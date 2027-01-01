import {
  activityLogEntries,
  and,
  asc,
  type Db,
  eq,
  inArray,
  isNull,
  members,
  streamPauses,
  user,
} from "@altsend/db";
import { buildRawMime, type SendRawEmailInput, type SendRawEmailResult } from "@altsend/email";
import type { SendSlotAnswer } from "./deliver-message.js";
import type { PauseReason, StreamName } from "./pause-stream.js";

// Tells the owners and the admins of an account that a stream was paused (D-016 item 1, D-018
// item 3, D-148). A timed job calls it. It is the only place that sends this email.
//
// - It looks at active pauses that nobody was told about yet (`alerted_at` is empty).
// - It takes a pause with one update that no other run can win, so two runs at once never tell
//   the same people twice. If no email could be sent at all, it gives the pause back, so the next
//   run tries again. A lost alert is worse than a late one.
// - It asks the send limiter for a transactional slot before each email, like every SES call
//   (CLAUDE.md). A held slot stops the run for that pause. Nothing is lost: see above.
// - An email goes to a person who has the role `owner` or `admin` in the account. These are our
//   own users, not contacts, so the suppression list of the account does not apply.
// - It never logs or returns an address, a name or a body. The summary holds counts only.
export type PauseAlertConfig = {
  // The address the alert comes from. It must be on a domain that SES may send from.
  from: string;
  // The name people see, or nothing.
  fromName?: string | undefined;
  // Where a person lifts the pause. Nothing means no link in the email.
  dashboardUrl?: string | undefined;
  // The most pauses one run tells.
  limit: number;
};

export type PauseAlertDeps = {
  now: () => Date;
  // Asks the limiter for a transactional slot. The alert is always a transactional send.
  takeSlot: () => Promise<SendSlotAnswer>;
  send: (input: SendRawEmailInput) => Promise<SendRawEmailResult>;
};

export type PauseAlertSummary = {
  // Pauses that this run took, so it owes them an alert.
  pauses: number;
  // Emails that SES (or the test outbox) took.
  emails: number;
  // Emails that could not be built or sent.
  failed: number;
  // Pauses that the limiter held, so the run stopped for them.
  held: number;
  // Pauses with no owner or admin to tell. This should not happen.
  noRecipients: number;
  // Pauses given back, because no email could be sent. The next run tries again.
  retry: number;
};

const ALERT_ROLES = ["owner", "admin"] as const;

const WHY: Record<PauseReason, string> = {
  bounce_rate: "Too many of your emails bounced.",
  complaint_rate: "Too many people marked your emails as spam.",
  ses_block: "Our email provider stopped all sending for your account.",
};

const EFFECT: Record<StreamName, string> = {
  transactional:
    "Emails such as password resets and receipts are not sent until a person lifts the pause.",
  marketing: "Broadcasts and other marketing emails are not sent until a person lifts the pause.",
};

// The subject and the words of one alert. It has no address and no name in it.
export function buildPauseAlert(
  pause: { stream: StreamName; reason: PauseReason },
  dashboardUrl?: string | undefined,
): { subject: string; text: string } {
  const lines = [
    `We paused your ${pause.stream} emails.`,
    "",
    `What happened: ${WHY[pause.reason]}`,
    "",
    `What this means: ${EFFECT[pause.stream]}`,
    "",
    "What to do: check the cause first. An owner or an admin can then lift the pause.",
  ];
  if (dashboardUrl !== undefined && dashboardUrl !== "") {
    lines.push("", `Open the dashboard: ${dashboardUrl}`);
  }
  lines.push("");
  return { subject: `Your ${pause.stream} emails are paused`, text: lines.join("\n") };
}

export async function alertStreamPauses(
  db: Db,
  deps: PauseAlertDeps,
  config: PauseAlertConfig,
): Promise<PauseAlertSummary> {
  const summary: PauseAlertSummary = {
    pauses: 0,
    emails: 0,
    failed: 0,
    held: 0,
    noRecipients: 0,
    retry: 0,
  };
  const now = deps.now();

  const waiting = await db
    .select({
      id: streamPauses.id,
      accountId: streamPauses.accountId,
      stream: streamPauses.stream,
      reason: streamPauses.reason,
    })
    .from(streamPauses)
    // A lifted pause needs no alert. Oldest first, so none waits for ever.
    .where(and(isNull(streamPauses.alertedAt), isNull(streamPauses.liftedAt)))
    .orderBy(asc(streamPauses.createdAt), asc(streamPauses.id))
    .limit(config.limit);

  for (const pause of waiting) {
    // The claim. The statement itself checks that nobody else has it.
    const claimed = await db
      .update(streamPauses)
      .set({ alertedAt: now })
      .where(
        and(
          eq(streamPauses.id, pause.id),
          isNull(streamPauses.alertedAt),
          isNull(streamPauses.liftedAt),
        ),
      )
      .returning({ id: streamPauses.id });
    if (claimed.length === 0) continue;
    summary.pauses += 1;

    const recipients = await db
      .select({ email: user.email })
      .from(members)
      .innerJoin(user, eq(user.id, members.userId))
      .where(and(eq(members.accountId, pause.accountId), inArray(members.role, [...ALERT_ROLES])))
      .orderBy(asc(members.createdAt), asc(members.id));
    if (recipients.length === 0) {
      summary.noRecipients += 1;
      continue;
    }

    const alert = buildPauseAlert(pause, config.dashboardUrl);
    let sent = 0;
    for (const [index, recipient] of recipients.entries()) {
      const slot = await deps.takeSlot();
      if (!slot.allowed) {
        summary.held += 1;
        break;
      }
      // The message ID names the pause and the place of the person. It matches no row of
      // `messages`, so an event that comes back for it is counted and dropped.
      const messageId = `${pause.id}_${index}`;
      const built = buildRawMime({
        messageId,
        stream: "transactional",
        from: config.from,
        fromName: config.fromName,
        to: recipient.email,
        subject: alert.subject,
        text: alert.text,
        date: now,
      });
      if (!built.ok) {
        summary.failed += 1;
        continue;
      }
      const result = await deps.send({ mime: built.mime, messageId });
      if (result.ok) {
        sent += 1;
        summary.emails += 1;
      } else {
        summary.failed += 1;
      }
    }

    if (sent === 0) {
      // Nobody was told. Give the pause back, so the next run tries again.
      await db
        .update(streamPauses)
        .set({ alertedAt: null })
        .where(and(eq(streamPauses.id, pause.id), eq(streamPauses.alertedAt, now)));
      summary.retry += 1;
      continue;
    }
    await db.insert(activityLogEntries).values({
      accountId: pause.accountId,
      actorType: "system",
      action: `stream.pause_alerted.${pause.stream}`,
      targetType: "stream_pause",
      targetId: pause.id,
    });
  }
  return summary;
}
