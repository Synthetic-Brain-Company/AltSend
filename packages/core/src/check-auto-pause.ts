import {
  and,
  count,
  countDistinct,
  type Db,
  emailEvents,
  eq,
  gte,
  inArray,
  messages,
} from "@altsend/db";
import {
  type AutoPauseConfig,
  type AutoPauseDecision,
  evaluateAutoPause,
} from "@altsend/safeguards";
import { type PauseStreamResult, pauseStream, type StreamName } from "./pause-stream.js";

// Mail that left our queue. A queued or failed email is not mail that SES took.
const SENT_STATUSES = ["sent", "delivered", "bounced", "complained"] as const;
const WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export type CheckAutoPauseInput = {
  accountId: string;
  stream: StreamName;
  // The time to judge at. The caller passes it, so a test can pick it.
  now: Date;
};

export type CheckAutoPauseResult = {
  decision: AutoPauseDecision;
  // Set when this call paused the stream, or found it already paused. `null` when no pause was due.
  pause: PauseStreamResult | null;
  // The counts the decision used, for the dashboard and the log.
  window: { sent: number; complaints: number };
};

// Counts one stream's mail and complaints over the last 30 days, applies the auto-pause
// rules and pauses the stream when they say so. It judges one stream of one account, and only
// that stream pauses. It is safe to run again and again: a second run finds the first pause.
//
// Only the complaint rate is judged here. A bounce rate needs "one send", and that is not
// defined yet for transactional mail (D-013). A send with no recipients and no bounces tells
// the rules to leave the bounce rate out.
//
// Not done here yet: the job that calls this, who is told, and who may lift the pause.
export async function checkAutoPause(
  db: Db,
  config: AutoPauseConfig,
  input: CheckAutoPauseInput,
): Promise<CheckAutoPauseResult> {
  const { accountId, stream, now } = input;
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);

  const inStream = and(eq(messages.accountId, accountId), eq(messages.stream, stream));

  const [sentRow] = await db
    .select({ value: count() })
    .from(messages)
    .where(
      and(inStream, inArray(messages.status, [...SENT_STATUSES]), gte(messages.createdAt, since)),
    );

  // One message counts once, even when SES sends the complaint twice.
  const [complaintRow] = await db
    .select({ value: countDistinct(emailEvents.messageId) })
    .from(emailEvents)
    .innerJoin(
      messages,
      and(eq(messages.accountId, emailEvents.accountId), eq(messages.id, emailEvents.messageId)),
    )
    .where(and(inStream, eq(emailEvents.type, "complaint"), gte(emailEvents.occurredAt, since)));

  const sent = sentRow?.value ?? 0;
  const complaints = complaintRow?.value ?? 0;

  const decision = evaluateAutoPause(config, {
    send: { recipients: 0, hardBounces: 0 },
    last30Days: { sent, complaints },
  });

  const pause = decision.pause
    ? await pauseStream(db, {
        accountId,
        actor: { type: "system" },
        stream,
        reason: "complaint_rate",
      })
    : null;

  return { decision, pause, window: { sent, complaints } };
}
