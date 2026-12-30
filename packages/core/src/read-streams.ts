import { and, type Db, eq, isNull, streamPauses } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import type { PauseReason, StreamName } from "./pause-stream.js";
import type { ServiceError } from "./send-transactional.js";

// The streams, in the order that we always give them (D-064).
const STREAMS: readonly StreamName[] = ["transactional", "marketing"];

// Where one stream of one account stands (D-064). A stream is `paused` while it has a pause that no
// person has lifted. The two streams are separate: a marketing pause never touches transactional
// mail (CLAUDE.md, rule 3).
export type StreamStatus = {
  stream: StreamName;
  status: "running" | "paused";
  // The active pause, or null when the stream is running.
  pause: { id: string; reason: PauseReason; pausedAt: Date } | null;
};

export type GetStreamsResult =
  { ok: true; streams: StreamStatus[] } | { ok: false; error: ServiceError };

// Says which streams of the caller's account are paused, and why (D-064). It checks the
// `emails:read` scope, and the account comes from the caller. Both streams are always in the
// answer. Reading is not written to the activity log.
export async function getStreamsAs(db: Db, caller: KeyCaller): Promise<GetStreamsResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }
  return { ok: true, streams: await readStreamStatuses(db, caller.accountId) };
}

// Both streams of one account, with the pause that is active, if any. The read of the account
// (D-128) uses it too, after it checked its own scope.
export async function readStreamStatuses(db: Db, accountId: string): Promise<StreamStatus[]> {
  const active = await db
    .select({
      id: streamPauses.id,
      stream: streamPauses.stream,
      reason: streamPauses.reason,
      pausedAt: streamPauses.createdAt,
    })
    .from(streamPauses)
    // A pause that was lifted stays as history, and does not count here.
    .where(and(eq(streamPauses.accountId, accountId), isNull(streamPauses.liftedAt)));
  return STREAMS.map((stream): StreamStatus => {
    const pause = active.find((row) => row.stream === stream);
    return pause === undefined
      ? { stream, status: "running", pause: null }
      : {
          stream,
          status: "paused",
          pause: { id: pause.id, reason: pause.reason, pausedAt: pause.pausedAt },
        };
  });
}
