import { activityLogEntries, and, type Db, desc, eq, gte, lt, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { ServiceError } from "./send-transactional.js";

const ACTIVITY_ID = /^act_[0-9A-Za-z]{24}$/;

// What a customer may see about one entry of the activity log (D-066): who did what, to what, and
// when. The log holds IDs and action names. It never holds an address, a message body or a key.
export type ActivityRead = {
  id: string;
  actorType: "person" | "agent" | "key" | "system";
  // The ID of the person, agent or key. It is null for the system.
  actorId: string | null;
  // What was done, for example `api_key.created` or `stream.paused.marketing`.
  action: string;
  // What it was done to. Both are null when the action has no single target.
  targetType: string | null;
  targetId: string | null;
  createdAt: Date;
};

export type ReadActivityInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  actorType?: ActivityRead["actorType"];
  // Only entries by this person, agent or key, exactly (D-095).
  actorId?: string;
  // Only this action, exactly.
  action?: string;
  targetType?: string;
  targetId?: string;
  // Only entries made at or after this time (D-076).
  since?: Date;
  // Only entries made before this time (D-076).
  until?: Date;
};

export type ReadActivityResult =
  | { ok: true; entries: ActivityRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

// Reads the activity log of the caller's account, newest first, one page at a time (D-066). It
// checks the `activity:read` scope, and the account comes from the caller. The log shows what
// people, agents and keys did, so it has its own scope. Reading the log is not written to the log:
// the log holds changes, and no row changes here (D-054).
export async function readActivityAs(
  db: Db,
  caller: KeyCaller,
  input: ReadActivityInput,
): Promise<ReadActivityResult> {
  if (!caller.scopes.includes("activity:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message:
          "This API key cannot read the activity log. Use a key with the activity:read scope.",
      },
    };
  }
  const request = readPage(input, ACTIVITY_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({
      id: activityLogEntries.id,
      actorType: activityLogEntries.actorType,
      actorId: activityLogEntries.actorId,
      action: activityLogEntries.action,
      targetType: activityLogEntries.targetType,
      targetId: activityLogEntries.targetId,
      createdAt: activityLogEntries.createdAt,
      createdAtText: timeText(activityLogEntries.createdAt),
    })
    .from(activityLogEntries)
    .where(
      and(
        eq(activityLogEntries.accountId, caller.accountId),
        input.actorType === undefined
          ? undefined
          : eq(activityLogEntries.actorType, input.actorType),
        input.actorId === undefined ? undefined : eq(activityLogEntries.actorId, input.actorId),
        input.action === undefined ? undefined : eq(activityLogEntries.action, input.action),
        input.targetType === undefined
          ? undefined
          : eq(activityLogEntries.targetType, input.targetType),
        input.targetId === undefined ? undefined : eq(activityLogEntries.targetId, input.targetId),
        input.since === undefined ? undefined : gte(activityLogEntries.createdAt, input.since),
        input.until === undefined ? undefined : lt(activityLogEntries.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${activityLogEntries.createdAt}, ${activityLogEntries.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two entries made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(activityLogEntries.createdAt), desc(activityLogEntries.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    entries: page.map(({ createdAtText: _time, ...entry }) => entry),
    nextCursor,
  };
}

export type GetActivityEntryResult =
  { ok: true; entry: ActivityRead } | { ok: false; error: ServiceError };

// Reads one entry of the activity log of the caller's account by its ID (D-073). An entry of
// another account gets the same answer as one that does not exist: `activity_not_found`.
export async function getActivityEntryAs(
  db: Db,
  caller: KeyCaller,
  input: { entryId: string },
): Promise<GetActivityEntryResult> {
  if (!caller.scopes.includes("activity:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message:
          "This API key cannot read the activity log. Use a key with the activity:read scope.",
      },
    };
  }
  const [row] = await db
    .select({
      id: activityLogEntries.id,
      actorType: activityLogEntries.actorType,
      actorId: activityLogEntries.actorId,
      action: activityLogEntries.action,
      targetType: activityLogEntries.targetType,
      targetId: activityLogEntries.targetId,
      createdAt: activityLogEntries.createdAt,
    })
    .from(activityLogEntries)
    .where(
      and(
        eq(activityLogEntries.accountId, caller.accountId),
        eq(activityLogEntries.id, input.entryId),
      ),
    );
  if (!row) {
    return {
      ok: false,
      error: {
        code: "activity_not_found",
        message: "No activity entry with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }
  return { ok: true, entry: row };
}
