import { activityLogEntries, and, type Db, eq, isNull, streamPauses } from "@altsend/db";
import type { Actor } from "./send-transactional.js";

export type StreamName = "transactional" | "marketing";
export type PauseReason = "bounce_rate" | "complaint_rate" | "ses_block";

export type PauseStreamInput = {
  accountId: string;
  actor: Actor;
  stream: StreamName;
  reason: PauseReason;
};

export type PauseStreamResult = { pauseId: string; alreadyPaused: boolean };

// Pauses one stream of one account. Safe to call twice: a stream that is already paused
// keeps its first pause and its first reason. Five calls at once make one pause.
// The other stream is never touched. The activity log names the pause by ID only.
//
// Nothing here lifts a pause. `liftStreamPause` does that, and only an owner or an admin may call it
// (D-052).
// Not done here yet: who may call this (it is for our own jobs). Telling the owners and the admins
// is done by `alertStreamPauses` (D-148), which a timed job runs.
export async function pauseStream(db: Db, input: PauseStreamInput): Promise<PauseStreamResult> {
  const { accountId, actor, stream, reason } = input;

  return db.transaction(async (tx) => {
    // No target on purpose: the active-pause index is partial, and this skips any clash.
    const [created] = await tx
      .insert(streamPauses)
      .values({ accountId, stream, reason })
      .onConflictDoNothing()
      .returning({ id: streamPauses.id });

    if (created) {
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id ?? null,
        action: `stream.paused.${stream}`,
        targetType: "stream_pause",
        targetId: created.id,
      });
      return { pauseId: created.id, alreadyPaused: false };
    }

    const [existing] = await tx
      .select({ id: streamPauses.id })
      .from(streamPauses)
      .where(
        and(
          eq(streamPauses.accountId, accountId),
          eq(streamPauses.stream, stream),
          isNull(streamPauses.liftedAt),
        ),
      );
    if (!existing) throw new Error("Pause was not saved.");
    return { pauseId: existing.id, alreadyPaused: true };
  });
}
