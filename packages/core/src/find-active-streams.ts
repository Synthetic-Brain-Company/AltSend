import { and, type Db, emailEvents, eq, gte, inArray, messages } from "@altsend/db";
import type { StreamName } from "./pause-stream.js";

// One stream of one account.
export type ActiveStream = { accountId: string; stream: StreamName };

// Finds the streams that have something new for the auto-pause check to judge (D-049). A stream
// is active when, since `since`, either of these happened:
//   1. SES took an email of that stream. More mail can make a rate big enough to count, because a
//      rate with too few emails behind it never pauses a stream.
//   2. A hard bounce or a complaint for that stream was saved. A complaint can come days after
//      the email. So this uses the time we saved the event, not the time SES says it happened.
// It only says which streams to look at. It does not judge them. `checkAutoPause` does that, and
// it reads its own counts, so a stream found here by mistake costs one check and nothing else.
//
// A stream that is already paused is found too. Checking it again is safe (`pauseStream` keeps the
// first pause).
export async function findActiveStreams(
  db: Pick<Db, "selectDistinct">,
  input: { since: Date },
): Promise<ActiveStream[]> {
  const sent = await db
    .selectDistinct({ accountId: messages.accountId, stream: messages.stream })
    .from(messages)
    // An email with no `sentAt` was never taken by SES, and a comparison with an empty value is never
    // true, so it is left out.
    .where(gte(messages.sentAt, input.since));

  const events = await db
    .selectDistinct({ accountId: messages.accountId, stream: messages.stream })
    .from(emailEvents)
    .innerJoin(
      messages,
      and(eq(messages.accountId, emailEvents.accountId), eq(messages.id, emailEvents.messageId)),
    )
    .where(
      and(
        inArray(emailEvents.type, ["hard_bounce", "complaint"]),
        gte(emailEvents.createdAt, input.since),
      ),
    );

  // The same stream can be in both lists. It is listed once.
  const found = new Map<string, ActiveStream>();
  for (const row of [...sent, ...events]) {
    found.set(`${row.accountId}/${row.stream}`, { accountId: row.accountId, stream: row.stream });
  }
  return [...found.values()];
}
