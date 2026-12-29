import {
  activityLogEntries,
  and,
  type Db,
  eq,
  inArray,
  isNull,
  lt,
  messages,
  or,
} from "@altsend/db";
import { finishBroadcastsOfMessages } from "./broadcast-results.js";

// The sweep finds transactional messages that are saved and still `queued`, that nobody has
// claimed, and that no job has reached for a while. The queue cannot be asked what it holds, so
// "no job" means "nothing queued this message since the cutoff" (D-036).
//
// A job can be missing for three reasons: the door saved the email and then could not queue it,
// the queue dropped a job after its last try (it went to the dead-letter queue), or a job was lost
// some other way. A held job puts itself back on the queue every few seconds and stamps the
// message each time, so a held message never looks stale.

export type QueuedMessage = { accountId: string; messageId: string };

// The stream to sweep. Without one, the sweep is for transactional mail, as it always was. The
// marketing stream is swept the same way, in its own call (D-106).
export type SweepStream = "transactional" | "marketing";

function checkWholeNumber(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a whole number above 0.`);
  }
}

// Messages whose latest queue time is before `olderThan`. The latest queue time is
// `last_queued_at`, or `created_at` when no job was added after the first. The oldest come first.
// A message that was claimed is never returned: the queue job never sends it again anyway.
export async function findStaleQueuedMessages(
  db: Pick<Db, "select">,
  input: { olderThan: Date; limit: number; stream?: SweepStream },
): Promise<QueuedMessage[]> {
  checkWholeNumber(input.limit, "The limit");
  const rows = await db
    .select({ accountId: messages.accountId, messageId: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.stream, input.stream ?? "transactional"),
        eq(messages.status, "queued"),
        isNull(messages.sendingStartedAt),
        lt(messages.createdAt, input.olderThan),
        or(isNull(messages.lastQueuedAt), lt(messages.lastQueuedAt, input.olderThan)),
      ),
    )
    .orderBy(messages.createdAt)
    .limit(input.limit);
  return rows;
}

// Writes the time a job was put on the queue for each message. A message that is no longer
// queued, or that is not in the given account, is left alone.
export async function markMessagesQueued(
  db: Pick<Db, "update">,
  list: readonly QueuedMessage[],
  at: Date,
): Promise<void> {
  const byAccount = new Map<string, string[]>();
  for (const { accountId, messageId } of list) {
    byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), messageId]);
  }
  for (const [accountId, ids] of byAccount) {
    await db
      .update(messages)
      .set({ lastQueuedAt: at })
      .where(
        and(
          eq(messages.accountId, accountId),
          inArray(messages.id, ids),
          eq(messages.status, "queued"),
        ),
      );
  }
}

// Fails the claims that nobody finished. The queue job claims a message before it calls SES. If
// the worker dies after that, the claim stays and the message stays `queued` for good, and the
// job never sends it again, because SES may have taken it (D-030). Such a message is marked
// `failed` with `outcome_unknown`, the same as when the answer from SES is lost, so a person
// can see it. A later delivery event can still move it up to delivered.
//
// Only a transactional message that is still `queued` and was claimed before `olderThan`
// changes. The update checks all of that again, so a message that was sent a moment ago is not
// touched, and two sweeps that run together fail each message once. Each one gets a
// `message.failed` row in the activity log, with IDs only (no address).
export async function failStuckClaims(
  db: Db,
  input: { olderThan: Date; limit: number; stream?: SweepStream },
): Promise<QueuedMessage[]> {
  checkWholeNumber(input.limit, "The limit");
  const failed = await db.transaction(async (tx) => {
    const stuck = and(
      eq(messages.stream, input.stream ?? "transactional"),
      eq(messages.status, "queued"),
      lt(messages.sendingStartedAt, input.olderThan),
    );
    const candidates = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(stuck)
      .orderBy(messages.sendingStartedAt)
      .limit(input.limit);
    if (candidates.length === 0) return [];
    const failed = await tx
      .update(messages)
      .set({ status: "failed", failureCode: "outcome_unknown" })
      .where(
        and(
          stuck,
          inArray(
            messages.id,
            candidates.map((row) => row.id),
          ),
        ),
      )
      .returning({ accountId: messages.accountId, messageId: messages.id });
    if (failed.length > 0) {
      await tx.insert(activityLogEntries).values(
        failed.map((row) => ({
          accountId: row.accountId,
          actorType: "system" as const,
          actorId: null,
          action: "message.failed",
          targetType: "message",
          targetId: row.messageId,
        })),
      );
    }
    return failed;
  });
  // A failed marketing email can be the last one of its broadcast (D-107).
  if ((input.stream ?? "transactional") === "marketing") {
    await finishBroadcastsOfMessages(db, failed);
  }
  return failed;
}
