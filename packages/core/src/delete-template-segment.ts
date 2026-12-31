import { activityLogEntries, and, broadcasts, type Db, eq, segments, templates } from "@altsend/db";
import { type KeyCaller, mayAskApproval } from "./api-keys.js";
import { openApproval, useApproval } from "./approvals.js";
import { checkWriteLimit } from "./key-control.js";
import { segmentNotFound } from "./load-segment.js";
import type { ServiceError } from "./send-transactional.js";
import { templateNotFound } from "./templates.js";

// Deletes a saved template or a saved segment (D-129). Deleting data goes through the approval
// gate (CLAUDE.md, rule 2, D-098), exactly as a list delete does (D-103): the first call saves a
// request and deletes nothing. After an owner or an admin approved it, the same call deletes, once.
//
// A template is only words that were copied when they were used, so no draft or email points at it.
// A segment can be pointed at by a broadcast draft, and that draft keeps a copy of the rule. The
// broadcast is the record of whom it went to, so a segment that a broadcast points at is kept
// (`segment_in_use`), as a list is.

const TEMPLATE_ID = /^tpl_[0-9A-Za-z]{24}$/;
const SEGMENT_ID = /^seg_[0-9A-Za-z]{24}$/;

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const writeTemplates = () =>
  fail(
    "missing_scope",
    "This API key cannot change templates. Use a key with the templates:write scope.",
  );
const writeSegments = () =>
  fail(
    "missing_scope",
    "This API key cannot change segments. Use a key with the segments:write scope.",
  );
const segmentInUse = () =>
  fail(
    "segment_in_use",
    "A broadcast uses this segment, so it cannot be deleted. Keep it, or make a new broadcast without this segment first.",
    "id",
  );
const needsPerson = () =>
  fail(
    "approval_required",
    "This action needs a person to approve it, and this API key cannot ask for approval. Ask a person to do it, or use a key that can ask.",
  );

class Rollback extends Error {
  constructor(readonly error: ServiceError) {
    super(error.code);
  }
}

export type DeleteTemplateResult =
  | { ok: true; outcome: "deleted"; templateId: string }
  | { ok: true; outcome: "approval_pending"; templateId: string; approvalId: string }
  | Failure;

export type DeleteSegmentResult =
  | { ok: true; outcome: "deleted"; segmentId: string }
  | { ok: true; outcome: "approval_pending"; segmentId: string; approvalId: string }
  | Failure;

async function readTemplateName(
  db: Pick<Db, "select">,
  accountId: string,
  templateId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ name: templates.name })
    .from(templates)
    .where(and(eq(templates.accountId, accountId), eq(templates.id, templateId)));
  return row?.name ?? null;
}

async function readSegmentName(
  db: Pick<Db, "select">,
  accountId: string,
  segmentId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ name: segments.name })
    .from(segments)
    .where(and(eq(segments.accountId, accountId), eq(segments.id, segmentId)));
  return row?.name ?? null;
}

async function usedByBroadcast(
  db: Pick<Db, "select">,
  accountId: string,
  segmentId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: broadcasts.id })
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.segmentId, segmentId)))
    .limit(1);
  return row !== undefined;
}

// Deletes a template. It needs `templates:write`. Another account's template gets the same answer
// as one that does not exist.
export async function deleteTemplateAs(
  db: Db,
  caller: KeyCaller,
  input: { templateId: string },
): Promise<DeleteTemplateResult> {
  if (!caller.scopes.includes("templates:write")) return writeTemplates();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!TEMPLATE_ID.test(input.templateId)) return templateNotFound();
  const { accountId } = caller;
  const templateId = input.templateId;
  const name = await readTemplateName(db, accountId, templateId);
  if (name === null) return templateNotFound();
  const actor = { type: "key" as const, id: caller.keyId };

  try {
    const used = await db.transaction(async (tx) => {
      const approval = await useApproval(tx, {
        accountId,
        actor,
        kind: "delete_data",
        subjectType: "template",
        subjectId: templateId,
      });
      if (!approval.ok) return false;
      const [gone] = await tx
        .delete(templates)
        .where(and(eq(templates.accountId, accountId), eq(templates.id, templateId)))
        .returning({ id: templates.id });
      // Another call deleted it first. The rollback gives the approval back.
      if (!gone) throw new Rollback(templateNotFound().error);
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id,
        action: "template.deleted",
        targetType: "template",
        targetId: templateId,
      });
      return true;
    });
    if (used) return { ok: true, outcome: "deleted", templateId };
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }

  // A call at the same moment may have deleted the template with the approval just now.
  if ((await readTemplateName(db, accountId, templateId)) === null) return templateNotFound();

  // A key in the mode `blocked` never asks a person (D-100). The action is refused.
  if (!mayAskApproval(caller)) return needsPerson();

  const asked = await openApproval(db, {
    accountId,
    actor,
    kind: "delete_data",
    subjectType: "template",
    subjectId: templateId,
    summary: `Delete the template "${name}".`,
  });
  if (!asked.ok) return asked;
  return { ok: true, outcome: "approval_pending", templateId, approvalId: asked.approvalId };
}

// Deletes a segment. It needs `segments:write`. A segment that a broadcast points at is kept.
export async function deleteSegmentAs(
  db: Db,
  caller: KeyCaller,
  input: { segmentId: string },
): Promise<DeleteSegmentResult> {
  if (!caller.scopes.includes("segments:write")) return writeSegments();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!SEGMENT_ID.test(input.segmentId)) return segmentNotFound();
  const { accountId } = caller;
  const segmentId = input.segmentId;
  const name = await readSegmentName(db, accountId, segmentId);
  if (name === null) return segmentNotFound();
  // A person is not asked to approve something that cannot happen.
  if (await usedByBroadcast(db, accountId, segmentId)) return segmentInUse();
  const actor = { type: "key" as const, id: caller.keyId };

  try {
    const used = await db.transaction(async (tx) => {
      const approval = await useApproval(tx, {
        accountId,
        actor,
        kind: "delete_data",
        subjectType: "segment",
        subjectId: segmentId,
      });
      if (!approval.ok) return false;
      // Checked again inside the transaction: a broadcast may have been made since. The rollback
      // gives the approval back.
      if (await usedByBroadcast(tx, accountId, segmentId)) throw new Rollback(segmentInUse().error);
      const [gone] = await tx
        .delete(segments)
        .where(and(eq(segments.accountId, accountId), eq(segments.id, segmentId)))
        .returning({ id: segments.id });
      if (!gone) throw new Rollback(segmentNotFound().error);
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id,
        action: "segment.deleted",
        targetType: "segment",
        targetId: segmentId,
      });
      return true;
    });
    if (used) return { ok: true, outcome: "deleted", segmentId };
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }

  if ((await readSegmentName(db, accountId, segmentId)) === null) return segmentNotFound();

  if (!mayAskApproval(caller)) return needsPerson();

  const asked = await openApproval(db, {
    accountId,
    actor,
    kind: "delete_data",
    subjectType: "segment",
    subjectId: segmentId,
    summary: `Delete the segment "${name}".`,
  });
  if (!asked.ok) return asked;
  return { ok: true, outcome: "approval_pending", segmentId, approvalId: asked.approvalId };
}
