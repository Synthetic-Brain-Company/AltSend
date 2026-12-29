import { activityLogEntries, and, asc, type Db, eq, isNull, lt, messages, ne } from "@altsend/db";
import type { BodyEraser } from "./body-store.js";

export type DeleteOldBodiesDeps = {
  now: () => Date;
  bodies: BodyEraser;
};

export type DeleteOldBodiesInput = {
  // How old an email must be before its body goes, in milliseconds. It comes from a setting.
  retentionMs: number;
  // The most bodies one run deletes. It comes from a setting.
  batchSize: number;
};

export type DeleteOldBodiesSummary = {
  // How many emails the run looked at, how many bodies it deleted, and how many it could not.
  found: number;
  deleted: number;
  failed: number;
};

// Deletes the saved body of each email that ended and is older than the retention time (D-109).
// The body is private text, and nothing needs it after the email was handed to SES or failed.
//
// - Only an email that is not `queued` counts. A queued email may still need its body, so its
//   body is never deleted. This holds for every account and every stream.
// - The body is deleted first. The email is marked (`body_deleted_at`) after that worked, so a
//   body that could not be deleted is found again by the next run. Deleting twice is safe.
// - One email that fails does not stop the others. It is counted, and the run goes on.
// - Each deleted body writes one activity log entry by the system, with the email ID. The log
//   never holds an address or a word of the body.
// - A run handles at most `batchSize` emails, the oldest first, so a big backlog is cleared over
//   many runs and a run stays short.
export async function deleteOldBodies(
  db: Db,
  deps: DeleteOldBodiesDeps,
  input: DeleteOldBodiesInput,
): Promise<DeleteOldBodiesSummary> {
  const before = new Date(deps.now().getTime() - input.retentionMs);
  const found = await db
    .select({ id: messages.id, accountId: messages.accountId })
    .from(messages)
    .where(
      and(
        ne(messages.status, "queued"),
        isNull(messages.bodyDeletedAt),
        lt(messages.createdAt, before),
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .limit(input.batchSize);

  const summary: DeleteOldBodiesSummary = { found: found.length, deleted: 0, failed: 0 };
  for (const { id, accountId } of found) {
    try {
      await deps.bodies.delete({ accountId, messageId: id });
      await db.transaction(async (tx) => {
        const [marked] = await tx
          .update(messages)
          .set({ bodyDeletedAt: deps.now() })
          .where(
            and(
              eq(messages.accountId, accountId),
              eq(messages.id, id),
              ne(messages.status, "queued"),
              isNull(messages.bodyDeletedAt),
            ),
          )
          .returning({ id: messages.id });
        if (!marked) return;
        await tx.insert(activityLogEntries).values({
          accountId,
          actorType: "system",
          actorId: null,
          action: "message.body_deleted",
          targetType: "message",
          targetId: id,
        });
      });
      summary.deleted += 1;
    } catch {
      // Nothing about the email goes into an error or a log: only the count.
      summary.failed += 1;
    }
  }
  return summary;
}
