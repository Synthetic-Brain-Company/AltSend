import { activityLogEntries, and, type Db, eq, isNull, streamPauses } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import type { PauseRead } from "./list-pauses.js";
import type { StreamName } from "./pause-stream.js";
import type { PersonCaller } from "./person-caller.js";
import type { ServiceError } from "./send-transactional.js";

// Only these roles may lift a pause (D-016, D-052). A developer, a marketer and every key may not.
const LIFT_ROLES: readonly string[] = ["owner", "admin"];

export type LiftStreamPauseInput = { stream: StreamName };

export type LiftStreamPauseResult =
  // `lifted` is false when the stream had no active pause, for example when the same request is
  // sent twice. `pauseId` is the pause this call lifted, or null when it lifted none.
  { ok: true; lifted: boolean; pauseId: string | null } | { ok: false; error: ServiceError };

// Lifts the active pause on one stream of the caller's account (D-052). The stream sends again
// at once. Mail that was held while the stream was paused goes out when its queue job retries.
//
// Only a person who is an owner or an admin may call this. An agent key never can, and a
// developer or marketer never can. An agent may prepare the request, but a person has to be the
// one who lifts it (CLAUDE.md, "Agents prepare, people approve"). The check is here, in core, so
// the API, the dashboard and the MCP server cannot skip it. The caller type admits a key so that
// a wrong caller gets a plain refusal, not a crash.
//
// The account comes from the caller. Another account's pause cannot be named, so it cannot be
// touched. The pause stays in the table as history. A later pause on the same stream is a new
// row, and the auto-pause check counts only mail sent after this lift (`checkAutoPause`).
//
// Safe to call twice, and safe to call five times at once: only one call lifts the pause and
// writes the log entry. The log names the pause and the person by ID, never an address.
export async function liftStreamPause(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: LiftStreamPauseInput,
): Promise<LiftStreamPauseResult> {
  if (caller.kind !== "person" || !LIFT_ROLES.includes(caller.role)) {
    return {
      ok: false,
      error: {
        code: "missing_role",
        message: "Only an owner or an admin can lift a pause. Ask one of them to do it.",
      },
    };
  }
  const { accountId, userId } = caller;
  const { stream } = input;

  return db.transaction(async (tx): Promise<LiftStreamPauseResult> => {
    // One statement finds the active pause and lifts it, so two calls cannot both win.
    const [lifted] = await tx
      .update(streamPauses)
      .set({ liftedAt: new Date() })
      .where(
        and(
          eq(streamPauses.accountId, accountId),
          eq(streamPauses.stream, stream),
          isNull(streamPauses.liftedAt),
        ),
      )
      .returning({ id: streamPauses.id });
    if (!lifted) return { ok: true, lifted: false, pauseId: null };

    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "person",
      actorId: userId,
      action: `stream.lifted.${stream}`,
      targetType: "stream_pause",
      targetId: lifted.id,
    });
    return { ok: true, lifted: true, pauseId: lifted.id };
  });
}

const PAUSE_ID = /^pau_[0-9A-Za-z]{24}$/;

export type LiftPauseByIdResult =
  // `changed` is false when this pause was lifted before, for example when the same click is sent
  // twice. The pause is the pause as it is now.
  { ok: true; pause: PauseRead; changed: boolean } | { ok: false; error: ServiceError };

// Lifts one pause by its ID (D-140). The dashboard shows a list of pauses, so a person lifts the
// one they see. The rules are the rules of `liftStreamPause`: only an owner or an admin, never a
// key, and the account comes from the caller. The role is checked before the ID, so a developer or
// a marketer cannot find out which pauses exist.
//
// A pause of another account gets the same answer as one that does not exist: `pause_not_found`.
// A pause that was lifted already gives `changed: false` and writes nothing. One statement finds
// the active pause by its ID and lifts it, so five calls at once lift it once and write one log
// entry. The log names the pause and the person by ID, never an address.
export async function liftPauseAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: { pauseId: string },
): Promise<LiftPauseByIdResult> {
  if (caller.kind !== "person" || !LIFT_ROLES.includes(caller.role)) {
    return {
      ok: false,
      error: {
        code: "missing_role",
        message: "Only an owner or an admin can lift a pause. Ask one of them to do it.",
      },
    };
  }
  const notFound = {
    ok: false as const,
    error: {
      code: "pause_not_found" as const,
      message: "No pause with this ID. Check the ID and try again.",
      field: "id",
    },
  };
  if (!PAUSE_ID.test(input.pauseId)) return notFound;
  const { accountId, userId } = caller;

  return db.transaction(async (tx): Promise<LiftPauseByIdResult> => {
    const columns = {
      id: streamPauses.id,
      stream: streamPauses.stream,
      reason: streamPauses.reason,
      pausedAt: streamPauses.createdAt,
      liftedAt: streamPauses.liftedAt,
    };
    const [lifted] = await tx
      .update(streamPauses)
      .set({ liftedAt: new Date() })
      .where(
        and(
          eq(streamPauses.accountId, accountId),
          eq(streamPauses.id, input.pauseId),
          isNull(streamPauses.liftedAt),
        ),
      )
      .returning(columns);
    if (lifted) {
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "person",
        actorId: userId,
        action: `stream.lifted.${lifted.stream}`,
        targetType: "stream_pause",
        targetId: lifted.id,
      });
      return { ok: true, pause: lifted, changed: true };
    }
    const [existing] = await tx
      .select(columns)
      .from(streamPauses)
      .where(and(eq(streamPauses.accountId, accountId), eq(streamPauses.id, input.pauseId)));
    if (!existing) return notFound;
    return { ok: true, pause: existing, changed: false };
  });
}
