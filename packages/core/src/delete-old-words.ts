import {
  activityLogEntries,
  and,
  asc,
  broadcasts,
  type Db,
  eq,
  inArray,
  isNull,
  lt,
  sql,
} from "@altsend/db";

export type DeleteOldWordsDeps = { now: () => Date };

export type DeleteOldWordsInput = {
  // How long after its last change a broadcast keeps its words, in milliseconds. A setting.
  retentionMs: number;
  // The most broadcasts one run wipes. A setting.
  batchSize: number;
};

export type DeleteOldWordsSummary = {
  // How many broadcasts the run looked at, and how many it wiped.
  found: number;
  deleted: number;
};

// The statuses that mean the broadcast is over. A draft and a broadcast that is sending keep their
// words, because they may still be sent.
const ENDED = ["sent", "cancelled", "discarded"] as const;

// Is any email of the broadcast still waiting to be sent? The delivery code reads the words of the
// broadcast for each email that is queued, so those words must stay.
const WAITING = sql`exists (
  select 1 from messages m
  where m.account_id = ${broadcasts.accountId}
    and m.broadcast_id = ${broadcasts.id}
    and m.status = 'queued'
)`;

// Wipes the words of each broadcast that is over and older than the retention time (D-128). The
// words are private text, and nothing needs them after the last email left. The subject, the name
// and the audience stay, so the history still reads. It is the same idea as the body cleanup of
// transactional mail (D-109).
//
// - Only a broadcast that sent, was cancelled or was discarded counts, and only when none of its
//   emails is still queued. This holds for every account.
// - The text becomes empty, the HTML becomes null and `words_deleted_at` is set, in one change.
//   The change checks the same rules again, so a broadcast that changed since the first look is
//   left alone. Wiping twice is safe: a wiped broadcast is not looked at again.
// - Each wiped broadcast writes one activity log entry by the system, with the broadcast ID. The
//   log never holds a word of the text.
// - A run handles at most `batchSize` broadcasts, the oldest first.
export async function deleteOldBroadcastWords(
  db: Db,
  deps: DeleteOldWordsDeps,
  input: DeleteOldWordsInput,
): Promise<DeleteOldWordsSummary> {
  const before = new Date(deps.now().getTime() - input.retentionMs);
  const found = await db
    .select({ id: broadcasts.id, accountId: broadcasts.accountId })
    .from(broadcasts)
    .where(
      and(
        inArray(broadcasts.status, [...ENDED]),
        isNull(broadcasts.wordsDeletedAt),
        lt(broadcasts.updatedAt, before),
        sql`not ${WAITING}`,
      ),
    )
    .orderBy(asc(broadcasts.updatedAt), asc(broadcasts.id))
    .limit(input.batchSize);

  const summary: DeleteOldWordsSummary = { found: found.length, deleted: 0 };
  for (const { id, accountId } of found) {
    await db.transaction(async (tx) => {
      const [wiped] = await tx
        .update(broadcasts)
        .set({ bodyText: "", bodyHtml: null, wordsDeletedAt: deps.now() })
        .where(
          and(
            eq(broadcasts.accountId, accountId),
            eq(broadcasts.id, id),
            inArray(broadcasts.status, [...ENDED]),
            isNull(broadcasts.wordsDeletedAt),
            lt(broadcasts.updatedAt, before),
            sql`not ${WAITING}`,
          ),
        )
        .returning({ id: broadcasts.id });
      if (!wiped) return;
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "system",
        actorId: null,
        action: "broadcast.words_deleted",
        targetType: "broadcast",
        targetId: id,
      });
      summary.deleted += 1;
    });
  }
  return summary;
}
