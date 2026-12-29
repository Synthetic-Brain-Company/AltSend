import { and, type Db, desc, eq, gte, isNotNull, isNull, lt, sql, streamPauses } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { PauseReason, StreamName } from "./pause-stream.js";
import type { ServiceError } from "./send-transactional.js";

const PAUSE_ID = /^pau_[0-9A-Za-z]{24}$/;

// What a customer may see about one pause of a stream (D-069). A pause is active until a person
// lifts it. Lifted pauses stay as history.
export type PauseRead = {
  id: string;
  stream: StreamName;
  reason: PauseReason;
  pausedAt: Date;
  // The time a person lifted the pause, or null while it is active.
  liftedAt: Date | null;
};

export type ListPausesInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  stream?: StreamName;
  // Only pauses with this reason (D-093).
  reason?: PauseReason;
  // Only pauses that are on, or only pauses that were lifted.
  status?: "active" | "lifted";
  // Only pauses that began at or after this time.
  since?: Date;
  // Only pauses that began before this time.
  until?: Date;
  // Only pauses that a person lifted at or after this time (D-097). A pause that is still on has
  // no lift time, so it never matches.
  liftedSince?: Date;
  // Only pauses that a person lifted before this time (D-097). The same rule.
  liftedUntil?: Date;
};

export type ListPausesResult =
  { ok: true; pauses: PauseRead[]; nextCursor: string | null } | { ok: false; error: ServiceError };

// Lists the stream pauses of the caller's account, newest first, one page at a time (D-069). It
// checks the `emails:read` scope, and the account comes from the caller. `GET /v1/streams` says
// where each stream stands now. This list is the history behind it. Reading is not written to the
// activity log (D-054).
export async function listPausesAs(
  db: Db,
  caller: KeyCaller,
  input: ListPausesInput,
): Promise<ListPausesResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }
  const request = readPage(input, PAUSE_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({
      id: streamPauses.id,
      stream: streamPauses.stream,
      reason: streamPauses.reason,
      pausedAt: streamPauses.createdAt,
      liftedAt: streamPauses.liftedAt,
      pausedAtText: timeText(streamPauses.createdAt),
    })
    .from(streamPauses)
    .where(
      and(
        eq(streamPauses.accountId, caller.accountId),
        input.stream === undefined ? undefined : eq(streamPauses.stream, input.stream),
        input.reason === undefined ? undefined : eq(streamPauses.reason, input.reason),
        input.status === undefined
          ? undefined
          : input.status === "active"
            ? isNull(streamPauses.liftedAt)
            : isNotNull(streamPauses.liftedAt),
        input.since === undefined ? undefined : gte(streamPauses.createdAt, input.since),
        input.until === undefined ? undefined : lt(streamPauses.createdAt, input.until),
        input.liftedSince === undefined ? undefined : gte(streamPauses.liftedAt, input.liftedSince),
        input.liftedUntil === undefined ? undefined : lt(streamPauses.liftedAt, input.liftedUntil),
        after === null
          ? undefined
          : sql`(${streamPauses.createdAt}, ${streamPauses.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two pauses made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(streamPauses.createdAt), desc(streamPauses.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.pausedAtText, last.id) : null;
  return {
    ok: true,
    pauses: page.map(({ pausedAtText: _time, ...pause }) => pause),
    nextCursor,
  };
}

export type GetPauseResult = { ok: true; pause: PauseRead } | { ok: false; error: ServiceError };

// Reads one stream pause of the caller's account by its ID (D-075). A pause of another account
// gets the same answer as one that does not exist: `pause_not_found`. A lifted pause can be read:
// it stays as history.
export async function getPauseAs(
  db: Db,
  caller: KeyCaller,
  input: { pauseId: string },
): Promise<GetPauseResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }
  const [row] = await db
    .select({
      id: streamPauses.id,
      stream: streamPauses.stream,
      reason: streamPauses.reason,
      pausedAt: streamPauses.createdAt,
      liftedAt: streamPauses.liftedAt,
    })
    .from(streamPauses)
    .where(and(eq(streamPauses.accountId, caller.accountId), eq(streamPauses.id, input.pauseId)));
  if (!row) {
    return {
      ok: false,
      error: {
        code: "pause_not_found",
        message: "No pause with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }
  return { ok: true, pause: row };
}
