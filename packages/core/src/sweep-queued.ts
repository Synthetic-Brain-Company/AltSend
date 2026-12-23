import { and, type Db, eq, inArray, isNull, lt, messages, or } from "@altsend/db";

// The sweep finds transactional messages that are saved and still `queued`, that nobody has
// claimed, and that no job has reached for a while. The queue cannot be asked what it holds, so
// "no job" means "nothing queued this message since the cutoff" (D-036).
//
// A job can be missing for three reasons: the door saved the email and then could not queue it,
// the queue dropped a job after its last try (it went to the dead-letter queue), or a job was lost
// some other way. A held job puts itself back on the queue every few seconds and stamps the
// message each time, so a held message never looks stale.

export type QueuedMessage = { accountId: string; messageId: string };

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
  input: { olderThan: Date; limit: number },
): Promise<QueuedMessage[]> {
  checkWholeNumber(input.limit, "The limit");
  const rows = await db
    .select({ accountId: messages.accountId, messageId: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.stream, "transactional"),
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
