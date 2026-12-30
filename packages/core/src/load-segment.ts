import { and, type Db, eq, lists, segments } from "@altsend/db";
import { checkSegmentRule, listsOf, type SegmentRule } from "./segment-rule.js";
import type { ServiceError } from "./send-transactional.js";

// Reads a segment and checks a rule against an account (D-126). It is in its own file, so the
// broadcast drafts and the segments can both use it without a cycle of imports.

const SEGMENT_ID = /^seg_[0-9A-Za-z]{24}$/;
const LIST_ID = /^lst_[0-9A-Za-z]{24}$/;

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return {
    ok: false,
    error: field === undefined ? { code, message } : { code, message, field },
  };
}

export const segmentNotFound = (field = "id") =>
  fail("segment_not_found", "No segment with this ID. Check the ID and try again.", field);

export type SegmentSummary = {
  id: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
};
export type SegmentRead = SegmentSummary & { rule: SegmentRule };

export const summaryColumns = {
  id: segments.id,
  name: segments.name,
  createdAt: segments.createdAt,
  updatedAt: segments.updatedAt,
};
export const readColumns = { ...summaryColumns, rule: segments.rule };

type Row = SegmentSummary & { rule: unknown };
// A saved rule was checked before it was saved, so it has the right shape.
export const asRead = (row: Row): SegmentRead => ({ ...row, rule: row.rule as SegmentRule });

// Checks a rule from outside, and that every list it names is a list of this account.
export async function checkRuleInAccount(
  db: Pick<Db, "select">,
  accountId: string,
  input: unknown,
): Promise<{ ok: true; rule: SegmentRule } | Failure> {
  const checked = checkSegmentRule(input);
  if (!checked.ok) return fail("invalid_segment", checked.message, checked.field);
  for (const { index, listId } of listsOf(checked.rule)) {
    const found = LIST_ID.test(listId)
      ? (
          await db
            .select({ id: lists.id })
            .from(lists)
            .where(and(eq(lists.accountId, accountId), eq(lists.id, listId)))
        )[0]
      : undefined;
    if (!found) {
      return fail(
        "list_not_found",
        "No list with this ID in your account. Check the ID and try again.",
        `rule.conditions[${index}].listId`,
      );
    }
  }
  return checked;
}

// Reads one segment of an account, with its rule. A segment of another account is not found.
export async function loadSegment(
  db: Pick<Db, "select">,
  accountId: string,
  segmentId: string,
): Promise<SegmentRead | null> {
  if (!SEGMENT_ID.test(segmentId)) return null;
  const [row] = await db
    .select(readColumns)
    .from(segments)
    .where(and(eq(segments.accountId, accountId), eq(segments.id, segmentId)));
  return row === undefined ? null : asRead(row);
}
