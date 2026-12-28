import {
  and,
  count,
  countDistinct,
  type Db,
  desc,
  emailEvents,
  eq,
  gte,
  inArray,
  isNotNull,
  messages,
  streamPauses,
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

// The rules from `packages/safeguards`, plus two things only this function needs. Both come from
// settings (D-018). `minBounceSample` is required here, because a bounce check that cannot
// reach its minimum never fires.
export type CheckAutoPauseConfig = AutoPauseConfig & {
  // Fewest emails the bounce rate needs.
  minBounceSample: number;
  // How many of the latest emails of the transactional stream the bounce check looks at.
  bounceWindow: number;
};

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
  // The latest emails the bounce check looked at. `null` for marketing, which is judged per
  // send, and that waits for broadcasts (D-018).
  bounceWindow: { emails: number; hardBounces: number } | null;
};

// Counts one stream's mail and complaints over the last 30 days, applies the auto-pause
// rules and pauses the stream when they say so. It judges one stream of one account, and only
// that stream pauses. It is safe to run again and again: a second run finds the first pause.
//
// Complaints are judged for both streams over 30 days. Bounces are judged only for the
// transactional stream, over its latest `bounceWindow` emails (D-018). Marketing bounces are
// judged per send, and that needs broadcasts, which do not exist yet. A marketing stream is
// told it has no sends, so the rules leave its bounce rate out.
//
// After a person lifts a pause, only mail that SES took after the lift counts (D-052). Without
// this, the same old bounces would pause the stream again at once. The counts below use the latest
// lift of this stream, and a stream that was never lifted counts as before. A complaint still
// counts by the time it arrived (D-015), so a late complaint about old mail counts if it arrives
// after the lift.
//
// Not done here yet: who is told when a stream pauses.
export async function checkAutoPause(
  db: Db,
  config: CheckAutoPauseConfig,
  input: CheckAutoPauseInput,
): Promise<CheckAutoPauseResult> {
  const { accountId, stream, now } = input;
  const { bounceWindow, ...rules } = config;
  if (!Number.isInteger(bounceWindow) || bounceWindow < 1) {
    throw new Error("bounceWindow must be a whole number of at least 1.");
  }
  // A minimum that is bigger than the window can never be reached, so no bounce could pause.
  if (config.minBounceSample > bounceWindow) {
    throw new Error("minBounceSample must not be bigger than bounceWindow.");
  }
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);

  const [lastLift] = await db
    .select({ liftedAt: streamPauses.liftedAt })
    .from(streamPauses)
    .where(
      and(
        eq(streamPauses.accountId, accountId),
        eq(streamPauses.stream, stream),
        isNotNull(streamPauses.liftedAt),
      ),
    )
    .orderBy(desc(streamPauses.liftedAt))
    .limit(1);
  const liftedAt = lastLift?.liftedAt ?? null;
  // Mail that SES took before the lift is not counted. A message with no `sentAt` was never taken
  // by SES, so it cannot be counted after a lift either.
  const afterLift = liftedAt === null ? undefined : gte(messages.sentAt, liftedAt);
  const complaintsSince = liftedAt !== null && liftedAt > since ? liftedAt : since;

  const inStream = and(eq(messages.accountId, accountId), eq(messages.stream, stream));

  const [sentRow] = await db
    .select({ value: count() })
    .from(messages)
    .where(
      and(
        inStream,
        inArray(messages.status, [...SENT_STATUSES]),
        gte(messages.createdAt, since),
        afterLift,
      ),
    );

  // One message counts once, even when SES sends the complaint twice.
  const [complaintRow] = await db
    .select({ value: countDistinct(emailEvents.messageId) })
    .from(emailEvents)
    .innerJoin(
      messages,
      and(eq(messages.accountId, emailEvents.accountId), eq(messages.id, emailEvents.messageId)),
    )
    .where(
      and(
        inStream,
        eq(emailEvents.type, "complaint"),
        gte(emailEvents.occurredAt, complaintsSince),
      ),
    );

  const sent = sentRow?.value ?? 0;
  const complaints = complaintRow?.value ?? 0;

  let recent: CheckAutoPauseResult["bounceWindow"] = null;
  if (stream === "transactional") {
    const latest = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(inStream, inArray(messages.status, [...SENT_STATUSES]), afterLift))
      .orderBy(desc(messages.createdAt))
      .limit(bounceWindow);
    const ids = latest.map((row) => row.id);
    let hardBounces = 0;
    if (ids.length > 0) {
      // A message counts once, even when SES sends the bounce twice.
      const [bounceRow] = await db
        .select({ value: countDistinct(emailEvents.messageId) })
        .from(emailEvents)
        .where(
          and(
            eq(emailEvents.accountId, accountId),
            eq(emailEvents.type, "hard_bounce"),
            inArray(emailEvents.messageId, ids),
          ),
        );
      hardBounces = bounceRow?.value ?? 0;
    }
    recent = { emails: ids.length, hardBounces };
  }

  const decision = evaluateAutoPause(rules, {
    send: { recipients: recent?.emails ?? 0, hardBounces: recent?.hardBounces ?? 0 },
    last30Days: { sent, complaints },
  });

  const pause = decision.pause
    ? await pauseStream(db, {
        accountId,
        actor: { type: "system" },
        stream,
        // Both reasons can be true. The bounce rate comes first in the list.
        reason: decision.reasons[0] ?? "complaint_rate",
      })
    : null;

  return { decision, pause, window: { sent, complaints }, bounceWindow: recent };
}
