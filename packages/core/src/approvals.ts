import {
  activityLogEntries,
  and,
  type approvalKind,
  approvalRequests,
  type Db,
  desc,
  eq,
  gte,
  lt,
  sql,
} from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { PersonCaller } from "./person-caller.js";
import type { Actor, ServiceError } from "./send-transactional.js";

// The approval gate (D-098). It is the one place where a person approves an action that an agent,
// a key or another person prepared (CLAUDE.md, rule 2). The actions are a broadcast send, the
// release of a held send, a contact import over 1,000, a delete or a merge, and a change of a
// sending domain.
//
// How it works, in three steps:
//   1. `openApproval`: whoever prepares the action asks. This saves a request and sends nothing.
//   2. `decideApprovalAs`: a person who is an owner or an admin approves or rejects. No key and no
//      agent can. The check is here, in core, so the API, the dashboard and the MCP server cannot
//      skip it.
//   3. `useApproval`: the action asks to run. It runs only when a person approved it, and only
//      once. A second try, a rejected request or no request at all gives `approval_required`.
//
// A feature that needs approval calls `useApproval` before it does the action, in the same
// transaction as the action. If the action fails, the use is rolled back and the approval can be
// used again. No route, tool or agent calls SES or the send queue around this gate.

export type ApprovalKind = (typeof approvalKind.enumValues)[number];
export type ApprovalStatus = "pending" | "approved" | "rejected";

// Only these roles may decide (D-016, D-052). A developer, a marketer and every key may not.
const DECIDE_ROLES: readonly string[] = ["owner", "admin"];

const APPROVAL_ID = /^apr_[0-9A-Za-z]{24}$/;
const SUBJECT_TYPE = /^[a-z][a-z0-9_]{0,39}$/;
const SUBJECT_ID = /^[A-Za-z0-9_.-]{1,100}$/;
const SUMMARY_MAX_LENGTH = 300;
const NOTE_MAX_LENGTH = 300;
// A control character, such as a new line or a tab, does not belong in one plain sentence.
// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the point of the check.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

// What a customer may see about one request (D-098). The subject is an ID. The summary is a plain
// sentence that the person who decides reads. Neither holds an address or a body.
export type ApprovalRead = {
  id: string;
  kind: ApprovalKind;
  status: ApprovalStatus;
  subjectType: string;
  subjectId: string;
  summary: string;
  requestedByType: "person" | "agent" | "key" | "system";
  requestedById: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  // The user ID of the person who decided.
  decidedById: string | null;
  decisionNote: string | null;
  // The time the approved action ran, or null while it has not run.
  usedAt: Date | null;
};

function fail(code: ServiceError["code"], message: string, field?: string) {
  return {
    ok: false as const,
    error: field === undefined ? { code, message } : { code, message, field },
  };
}

function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const pg = cause as { code?: unknown; constraint_name?: unknown } | null;
  return pg?.code === "23505" && typeof pg.constraint_name === "string" ? pg.constraint_name : null;
}

const OPEN_CONSTRAINT = "approval_requests_one_open_idx";

export type OpenApprovalInput = {
  accountId: string;
  // Who prepared the action. The log names this actor.
  actor: Actor;
  kind: ApprovalKind;
  // The kind of thing and its ID, for example "broadcast" and a broadcast ID.
  subjectType: string;
  subjectId: string;
  // One plain sentence for the person who decides. No address, no body.
  summary: string;
};

export type OpenApprovalResult =
  // `created` is false when the same action already had an open request. That request is returned.
  | { ok: true; approvalId: string; status: ApprovalStatus; created: boolean }
  | { ok: false; error: ServiceError };

// Asks a person to approve one action (D-098). This only saves the request and writes a log entry.
// It does not run the action. The caller has already checked who may ask: a feature checks its own
// scope or role before it calls this. Asking twice for the same action gives the same request, so
// an agent that retries does not fill the list.
export async function openApproval(db: Db, input: OpenApprovalInput): Promise<OpenApprovalResult> {
  if (!SUBJECT_TYPE.test(input.subjectType)) {
    return fail(
      "invalid_approval",
      "The subject type must be lower case letters, digits and underscores, up to 40 characters.",
      "subjectType",
    );
  }
  if (!SUBJECT_ID.test(input.subjectId)) {
    return fail(
      "invalid_approval",
      "The subject ID must be 1 to 100 letters, digits, dots, dashes or underscores.",
      "subjectId",
    );
  }
  const summary = input.summary.trim();
  if (
    summary.length === 0 ||
    summary.length > SUMMARY_MAX_LENGTH ||
    CONTROL_CHARACTER.test(summary)
  ) {
    return fail(
      "invalid_approval",
      `The summary must be one plain sentence of 1 to ${SUMMARY_MAX_LENGTH} characters.`,
      "summary",
    );
  }

  try {
    return await db.transaction(async (tx): Promise<OpenApprovalResult> => {
      const [created] = await tx
        .insert(approvalRequests)
        .values({
          accountId: input.accountId,
          kind: input.kind,
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          summary,
          requestedByType: input.actor.type,
          requestedById: input.actor.id ?? null,
        })
        .returning({ id: approvalRequests.id });
      if (!created) throw new Error("The approval request was not saved.");
      await tx.insert(activityLogEntries).values({
        accountId: input.accountId,
        actorType: input.actor.type,
        actorId: input.actor.id ?? null,
        action: `approval.requested.${input.kind}`,
        targetType: "approval_request",
        targetId: created.id,
      });
      return { ok: true, approvalId: created.id, status: "pending", created: true };
    });
  } catch (error) {
    if (uniqueViolation(error) !== OPEN_CONSTRAINT) throw error;
  }
  // The same action already has an open request. Give that one back.
  const [open] = await db
    .select({ id: approvalRequests.id, status: approvalRequests.status })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.accountId, input.accountId),
        eq(approvalRequests.kind, input.kind),
        eq(approvalRequests.subjectType, input.subjectType),
        eq(approvalRequests.subjectId, input.subjectId),
        sql`(${approvalRequests.status} = 'pending' or (${approvalRequests.status} = 'approved' and ${approvalRequests.usedAt} is null))`,
      ),
    );
  if (!open) {
    // The open request was used or decided between the two statements. Ask again.
    return openApproval(db, input);
  }
  return { ok: true, approvalId: open.id, status: open.status, created: false };
}

export type DecideApprovalInput = {
  approvalId: string;
  decision: "approve" | "reject";
  // Why, in a few words. Optional.
  note?: string | undefined;
};

export type DecideApprovalResult =
  // `changed` is false when the request already had this same decision, for example when the same
  // click is sent twice.
  | { ok: true; status: "approved" | "rejected"; changed: boolean }
  | { ok: false; error: ServiceError };

// Approves or rejects one request of the caller's account (D-098). Only a person who is an owner
// or an admin may call this. An agent key never can, and a developer or a marketer never can
// (CLAUDE.md, "Agents prepare, people approve"). The caller type admits a key so that a wrong
// caller gets a plain refusal, not a crash.
//
// Another account's request gets the same answer as one that does not exist. A request that was
// decided the other way cannot be changed: a new request is needed. Safe to call twice, and safe
// to call five times at once: only one call decides, and it writes the log entry.
export async function decideApprovalAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: DecideApprovalInput,
): Promise<DecideApprovalResult> {
  if (caller.kind !== "person" || !DECIDE_ROLES.includes(caller.role)) {
    return fail(
      "missing_role",
      "Only an owner or an admin can approve or reject. Ask one of them to do it.",
    );
  }
  const note = input.note?.trim();
  if (note !== undefined && (note.length > NOTE_MAX_LENGTH || CONTROL_CHARACTER.test(note))) {
    return fail("invalid_note", `The note must be at most ${NOTE_MAX_LENGTH} characters.`, "note");
  }
  const notFound = fail(
    "approval_not_found",
    "No approval request with this ID. Check the ID and try again.",
    "id",
  );
  if (!APPROVAL_ID.test(input.approvalId)) return notFound;

  const { accountId, userId } = caller;
  const status = input.decision === "approve" ? "approved" : "rejected";
  return db.transaction(async (tx): Promise<DecideApprovalResult> => {
    // One statement finds the pending request and decides it, so two calls cannot both win.
    const [decided] = await tx
      .update(approvalRequests)
      .set({
        status,
        decidedAt: new Date(),
        decidedById: userId,
        decisionNote: note === undefined || note.length === 0 ? null : note,
      })
      .where(
        and(
          eq(approvalRequests.accountId, accountId),
          eq(approvalRequests.id, input.approvalId),
          eq(approvalRequests.status, "pending"),
        ),
      )
      .returning({ id: approvalRequests.id, kind: approvalRequests.kind });
    if (decided) {
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "person",
        actorId: userId,
        action: `approval.${status}.${decided.kind}`,
        targetType: "approval_request",
        targetId: decided.id,
      });
      return { ok: true, status, changed: true };
    }
    const [existing] = await tx
      .select({ status: approvalRequests.status })
      .from(approvalRequests)
      .where(
        and(eq(approvalRequests.accountId, accountId), eq(approvalRequests.id, input.approvalId)),
      );
    if (!existing) return notFound;
    if (existing.status === status) return { ok: true, status, changed: false };
    return fail(
      "approval_already_decided",
      `This request was already ${existing.status}. Ask for a new approval if you changed your mind.`,
      "id",
    );
  });
}

export type UseApprovalInput = {
  accountId: string;
  // Who runs the action. The log names this actor.
  actor: Actor;
  kind: ApprovalKind;
  subjectType: string;
  subjectId: string;
};

export type UseApprovalResult =
  { ok: true; approvalId: string } | { ok: false; error: ServiceError };

// Lets one approved action run, once (D-098). A feature calls this before it does the action, in
// the same transaction as the action, and does the action only when the answer is ok. The call
// finds an approved request for exactly this account, kind and subject that no one has used, and
// marks it as used in one statement. Two calls at once cannot both win, so the action runs once.
// A request that is pending, rejected, used, for another subject or for another account does not
// match: the answer is `approval_required`.
export async function useApproval(
  db: Pick<Db, "update" | "insert">,
  input: UseApprovalInput,
): Promise<UseApprovalResult> {
  const [used] = await db
    .update(approvalRequests)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(approvalRequests.accountId, input.accountId),
        eq(approvalRequests.kind, input.kind),
        eq(approvalRequests.subjectType, input.subjectType),
        eq(approvalRequests.subjectId, input.subjectId),
        eq(approvalRequests.status, "approved"),
        sql`${approvalRequests.usedAt} is null`,
      ),
    )
    .returning({ id: approvalRequests.id });
  if (!used) {
    return fail(
      "approval_required",
      "A person must approve this first. Ask an owner or an admin to approve it, then try again.",
    );
  }
  await db.insert(activityLogEntries).values({
    accountId: input.accountId,
    actorType: input.actor.type,
    actorId: input.actor.id ?? null,
    action: `approval.used.${input.kind}`,
    targetType: "approval_request",
    targetId: used.id,
  });
  return { ok: true, approvalId: used.id };
}

export type ListApprovalsInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  status?: ApprovalStatus;
  kind?: ApprovalKind;
  // Only requests made at or after this time.
  since?: Date;
  // Only requests made before this time.
  until?: Date;
};

export type ListApprovalsResult =
  | { ok: true; approvals: ApprovalRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

const READ_SCOPE_MESSAGE =
  "This API key cannot read approval requests. Use a key with the approvals:read scope.";

const approvalColumns = {
  id: approvalRequests.id,
  kind: approvalRequests.kind,
  status: approvalRequests.status,
  subjectType: approvalRequests.subjectType,
  subjectId: approvalRequests.subjectId,
  summary: approvalRequests.summary,
  requestedByType: approvalRequests.requestedByType,
  requestedById: approvalRequests.requestedById,
  createdAt: approvalRequests.createdAt,
  decidedAt: approvalRequests.decidedAt,
  decidedById: approvalRequests.decidedById,
  decisionNote: approvalRequests.decisionNote,
  usedAt: approvalRequests.usedAt,
};

// Lists the approval requests of the caller's account, newest first, one page at a time (D-098).
// It checks the `approvals:read` scope, and the account comes from the caller. A key can read
// requests, but it can never decide one. Reading is not written to the activity log (D-054).
export async function listApprovalsAs(
  db: Db,
  caller: KeyCaller,
  input: ListApprovalsInput,
): Promise<ListApprovalsResult> {
  if (!caller.scopes.includes("approvals:read")) return fail("missing_scope", READ_SCOPE_MESSAGE);
  const request = readPage(input, APPROVAL_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({ ...approvalColumns, createdAtText: timeText(approvalRequests.createdAt) })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.accountId, caller.accountId),
        input.status === undefined ? undefined : eq(approvalRequests.status, input.status),
        input.kind === undefined ? undefined : eq(approvalRequests.kind, input.kind),
        input.since === undefined ? undefined : gte(approvalRequests.createdAt, input.since),
        input.until === undefined ? undefined : lt(approvalRequests.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${approvalRequests.createdAt}, ${approvalRequests.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two requests made in the same microsecond. It is never
    // used as an order by itself.
    .orderBy(desc(approvalRequests.createdAt), desc(approvalRequests.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    approvals: page.map(({ createdAtText: _time, ...approval }) => approval),
    nextCursor,
  };
}

export type GetApprovalResult =
  { ok: true; approval: ApprovalRead } | { ok: false; error: ServiceError };

// Reads one approval request of the caller's account by its ID (D-098). A request of another
// account gets the same answer as one that does not exist: `approval_not_found`.
export async function getApprovalAs(
  db: Db,
  caller: KeyCaller,
  input: { approvalId: string },
): Promise<GetApprovalResult> {
  if (!caller.scopes.includes("approvals:read")) return fail("missing_scope", READ_SCOPE_MESSAGE);
  const [row] = await db
    .select(approvalColumns)
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.accountId, caller.accountId),
        eq(approvalRequests.id, input.approvalId),
      ),
    );
  if (!row) {
    return fail(
      "approval_not_found",
      "No approval request with this ID. Check the ID and try again.",
      "id",
    );
  }
  return { ok: true, approval: row };
}
