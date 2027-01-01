import {
  activityLogEntries,
  and,
  contacts,
  count,
  type Db,
  desc,
  eq,
  segments,
  sql,
} from "@altsend/db";
import { asPerson, type KeyCaller } from "./api-keys.js";
import { MAX_BROADCAST_NAME_LENGTH, REFUSED_IN_LINE } from "./broadcasts.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import { checkWriteLimit } from "./key-control.js";
import {
  asRead,
  checkRuleInAccount,
  loadSegment,
  readColumns,
  type SegmentRead,
  type SegmentSummary,
  segmentNotFound,
  summaryColumns,
} from "./load-segment.js";
import { ruleCondition, type SegmentRule, sameRule } from "./segment-rule.js";
import type { ServiceError } from "./send-transactional.js";

// Segments (D-126). A segment is a saved rule for who a broadcast reaches, such as "on this list,
// and the plan is pro". This file saves, changes and reads segments, and counts who matches. It
// sends nothing and asks for no approval. A broadcast draft copies the rule when it uses a
// segment, so a change to a segment never changes a draft that a person may have approved.

export const MAX_SEGMENT_NAME_LENGTH = MAX_BROADCAST_NAME_LENGTH;

const SEGMENT_ID = /^seg_[0-9A-Za-z]{24}$/;

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const writeScope = () =>
  fail(
    "missing_scope",
    "This API key cannot change segments. Use a key with the segments:write scope.",
  );
const readScope = () =>
  fail(
    "missing_scope",
    "This API key cannot read segments. Use a key with the segments:read scope.",
  );

function checkName(value: string): { ok: true; name: string } | Failure {
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_SEGMENT_NAME_LENGTH) {
    return fail(
      "invalid_segment",
      `The name must be 1 to ${MAX_SEGMENT_NAME_LENGTH} characters. Change it and try again.`,
      "name",
    );
  }
  if (REFUSED_IN_LINE.test(name)) {
    return fail(
      "invalid_segment",
      "The name cannot have line breaks, control characters or characters that change the text direction. Remove them and try again.",
      "name",
    );
  }
  return { ok: true, name };
}

export type CreateSegmentInput = {
  name: string;
  rule: unknown;
  // A repeat of the same key in the same account gives the first segment.
  idempotencyKey?: string | undefined;
};

export type CreateSegmentResult =
  // `created` is false when the same Idempotency-Key already made this segment.
  { ok: true; created: boolean; segment: SegmentRead } | Failure;

const IDEMPOTENCY_CONSTRAINT = "segments_account_id_idempotency_key_key";

function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const pg = cause as { code?: unknown; constraint_name?: unknown } | null;
  return pg?.code === "23505" && typeof pg.constraint_name === "string" ? pg.constraint_name : null;
}

// Saves a segment. It needs `segments:write`. All checks come first, so a refused call saves
// nothing. The log gets `segment.created` with the ID, never a part of the rule.
export async function createSegmentAs(
  db: Db,
  caller: KeyCaller,
  input: CreateSegmentInput,
): Promise<CreateSegmentResult> {
  if (!caller.scopes.includes("segments:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };

  const name = checkName(input.name);
  if (!name.ok) return name;
  const { accountId } = caller;
  const rule = await checkRuleInAccount(db, accountId, input.rule);
  if (!rule.ok) return rule;

  const key = input.idempotencyKey;
  const findByKey = async () => {
    if (key === undefined) return undefined;
    const [row] = await db
      .select(readColumns)
      .from(segments)
      .where(and(eq(segments.accountId, accountId), eq(segments.idempotencyKey, key)));
    return row === undefined ? undefined : asRead(row);
  };
  const earlier = await findByKey();
  if (earlier) return { ok: true, created: false, segment: earlier };

  try {
    const row = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(segments)
        .values({
          accountId,
          name: name.name,
          rule: rule.rule,
          ...(key === undefined ? {} : { idempotencyKey: key }),
        })
        .returning(readColumns);
      if (!made) throw new Error("The segment was not saved.");
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "segment.created",
        targetType: "segment",
        targetId: made.id,
      });
      return made;
    });
    return { ok: true, created: true, segment: asRead(row) };
  } catch (error) {
    // Two calls with the same key at the same moment: the second gets the first segment.
    if (uniqueViolation(error) === IDEMPOTENCY_CONSTRAINT) {
      const existing = await findByKey();
      if (existing) return { ok: true, created: false, segment: existing };
    }
    throw error;
  }
}

export type ListSegmentsResult =
  { ok: true; segments: SegmentSummary[]; nextCursor: string | null } | Failure;

// Lists the segments of the caller's account, newest first, one page at a time. It needs
// `segments:read`. The list shows no rule: read one segment to see it. Reading is not written to
// the activity log (D-054).
export async function listSegmentsAs(
  db: Db,
  caller: KeyCaller,
  input: { limit?: number | undefined; cursor?: string | undefined },
): Promise<ListSegmentsResult> {
  if (!caller.scopes.includes("segments:read")) return readScope();
  const request = readPage(input, SEGMENT_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({ ...summaryColumns, createdAtText: timeText(segments.createdAt) })
    .from(segments)
    .where(
      and(
        eq(segments.accountId, caller.accountId),
        after === null
          ? undefined
          : sql`(${segments.createdAt}, ${segments.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two segments made in the same microsecond.
    .orderBy(desc(segments.createdAt), desc(segments.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    segments: page.map(({ createdAtText: _time, ...segment }) => segment),
    nextCursor,
  };
}

export type GetSegmentResult = { ok: true; segment: SegmentRead } | Failure;

// Reads one segment of the caller's account, with its rule. It needs `segments:read`. A segment
// of another account gets the same answer as one that does not exist.
export async function getSegmentAs(
  db: Db,
  caller: KeyCaller,
  input: { segmentId: string },
): Promise<GetSegmentResult> {
  if (!caller.scopes.includes("segments:read")) return readScope();
  const row = await loadSegment(db, caller.accountId, input.segmentId);
  if (!row) return segmentNotFound();
  return { ok: true, segment: row };
}

export type UpdateSegmentInput = {
  segmentId: string;
  name?: string | undefined;
  rule?: unknown;
};

export type ChangeSegmentResult =
  // `changed` is false when nothing was different. Nothing was written or logged then.
  { ok: true; changed: boolean; segment: SegmentRead } | Failure;

// Changes a segment. It needs `segments:write`. Only the fields that are given change. A draft
// that used the segment before keeps its own copy of the old rule. Safe to repeat.
export async function updateSegmentAs(
  db: Db,
  caller: KeyCaller,
  input: UpdateSegmentInput,
): Promise<ChangeSegmentResult> {
  if (!caller.scopes.includes("segments:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!SEGMENT_ID.test(input.segmentId)) return segmentNotFound();

  const { accountId } = caller;
  const changes: Partial<{ name: string; rule: SegmentRule }> = {};
  if (input.name !== undefined) {
    const checked = checkName(input.name);
    if (!checked.ok) return checked;
    changes.name = checked.name;
  }
  if (input.rule !== undefined) {
    const checked = await checkRuleInAccount(db, accountId, input.rule);
    if (!checked.ok) return checked;
    changes.rule = checked.rule;
  }
  if (Object.keys(changes).length === 0) {
    return fail("invalid_segment", "Send at least one field to change: name or rule.");
  }

  return db.transaction(async (tx): Promise<ChangeSegmentResult> => {
    const [before] = await tx
      .select(readColumns)
      .from(segments)
      .where(and(eq(segments.accountId, accountId), eq(segments.id, input.segmentId)))
      .for("update");
    if (!before) return segmentNotFound();

    const different =
      (changes.name !== undefined && changes.name !== before.name) ||
      (changes.rule !== undefined && !sameRule(changes.rule, before.rule));
    if (!different) return { ok: true, changed: false, segment: asRead(before) };

    const [after] = await tx
      .update(segments)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(eq(segments.accountId, accountId), eq(segments.id, input.segmentId)))
      .returning(readColumns);
    if (!after) return segmentNotFound();
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "segment.updated",
      targetType: "segment",
      targetId: after.id,
    });
    return { ok: true, changed: true, segment: asRead(after) };
  });
}

export type SegmentCount = {
  id: string;
  // Contacts of the account that meet the rule.
  matching: number;
  // Of those, the people a broadcast would reach today: a stored opt-in and no suppression.
  reachable: number;
};

export type CountSegmentResult = { ok: true; count: SegmentCount } | Failure;

// Counts who is in a segment today (D-126). It needs `segments:read`. It gives two numbers and no
// address and no name, so it needs no `contacts:read`. It is not written to the activity log.
export async function countSegmentAs(
  db: Db,
  caller: KeyCaller,
  input: { segmentId: string },
): Promise<CountSegmentResult> {
  if (!caller.scopes.includes("segments:read")) return readScope();
  const { accountId } = caller;
  const row = await loadSegment(db, accountId, input.segmentId);
  if (!row) return segmentNotFound();
  const matching = ruleCondition(row.rule);
  const [all] = await db
    .select({ people: count() })
    .from(contacts)
    .where(and(eq(contacts.accountId, accountId), matching));
  const [reachable] = await db
    .select({ people: count() })
    .from(contacts)
    .where(
      and(
        eq(contacts.accountId, accountId),
        eq(contacts.subscriptionStatus, "subscribed"),
        sql`not exists (
          select 1 from suppressions s
          where s.account_id = ${contacts.accountId} and s.email = ${contacts.email}
        )`,
        matching,
      ),
    );
  return {
    ok: true,
    count: { id: row.id, matching: all?.people ?? 0, reachable: reachable?.people ?? 0 },
  };
}
