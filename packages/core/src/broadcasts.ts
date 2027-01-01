import {
  activityLogEntries,
  and,
  type broadcastStatus,
  broadcasts,
  contacts,
  type Db,
  desc,
  domains,
  eq,
  gte,
  isNotNull,
  isNull,
  listMembers,
  lists,
  lt,
  senderIdentities,
  sql,
} from "@altsend/db";
import { actorOf, asPerson, type KeyCaller, mayAskApproval } from "./api-keys.js";
import { openApproval } from "./approvals.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import { checkWriteLimit } from "./key-control.js";
import { loadSegment } from "./load-segment.js";
import { loadTemplate } from "./load-template.js";
import { placeholderMessage } from "./placeholders.js";
import { ruleCondition, type SegmentRule, sameRule, savedRule } from "./segment-rule.js";
import type { ServiceError } from "./send-transactional.js";
import { checkZonedTime } from "./zoned-time.js";

// Broadcast drafts (D-101). An agent or a key prepares a marketing email here. Nothing in this
// file sends mail. A send needs a person to approve it first (CLAUDE.md, rule 2), and the send
// itself is a later piece. What this file does: make a draft, change it, drop it, list and read
// drafts, and ask a person to approve a send.
//
// An approval names the draft AND its revision. Every edit makes a new revision, so a person who
// approved one text cannot be made to send another one.

export type BroadcastStatus = (typeof broadcastStatus.enumValues)[number];

export const MAX_BROADCAST_NAME_LENGTH = 100;
export const MAX_BROADCAST_SUBJECT_LENGTH = 200;
export const MAX_BROADCAST_TEXT_LENGTH = 100_000;
export const MAX_BROADCAST_HTML_LENGTH = 200_000;

const BROADCAST_ID = /^bct_[0-9A-Za-z]{24}$/;
const SENDER_ID = /^snd_[0-9A-Za-z]{24}$/;
const LIST_ID = /^lst_[0-9A-Za-z]{24}$/;
const SEGMENT_ID = /^seg_[0-9A-Za-z]{24}$/;
// A control character (line break, tab, and so on) or a character that changes the text direction
// (U+202A to U+202E and U+2066 to U+2069). A name and a subject are one plain line: a line break
// in a subject would end the header in the email.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
export const REFUSED_IN_LINE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
// A body may have line breaks and tabs, and no other control character.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
export const REFUSED_IN_BODY = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

// What a customer may see about a draft in a list (D-101). No body.
export type BroadcastSummary = {
  id: string;
  name: string;
  senderId: string;
  subject: string;
  // The list it goes to (D-103). `null` means every contact with a stored opt-in.
  listId: string | null;
  // The segment it goes to (D-126), or `null`. The rule is copied into the draft when the segment
  // is chosen, so a later change to the segment does not change who this draft reaches.
  segmentId: string | null;
  // When the draft is to be sent (D-127), or `null`. A draft with a time is not sent by a call: a
  // person approves it, a key arms it, and a timed job sends it at that time.
  scheduledFor: Date | null;
  // True when a person approved this revision with its time and a key armed it. The draft then
  // waits for its time. Any change to the draft makes it false again.
  scheduleApproved: boolean;
  // True when the retention job wiped the words (D-128). The text is then empty and the HTML is
  // null. Only a broadcast that ended can have lost its words.
  wordsDeleted: boolean;
  status: BroadcastStatus;
  // Grows with every edit. An approval is for one revision.
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};

// One draft, with the words that people will read.
export type BroadcastRead = BroadcastSummary & {
  bodyText: string;
  bodyHtml: string | null;
};

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const writeScope = () =>
  fail(
    "missing_scope",
    "This API key cannot change broadcasts. Use a key with the broadcasts:write scope.",
  );
const readScope = () =>
  fail(
    "missing_scope",
    "This API key cannot read broadcasts. Use a key with the broadcasts:read scope.",
  );
const notFound = () =>
  fail("broadcast_not_found", "No broadcast with this ID. Check the ID and try again.", "id");
const notDraft = () =>
  fail(
    "broadcast_not_draft",
    "This broadcast is not a draft: it was discarded, or it is already sending. Only a draft can be changed, discarded or sent for approval. Make a new draft.",
    "id",
  );
const alreadyScheduled = () =>
  fail(
    "broadcast_scheduled",
    "A person approved this broadcast and it waits for its send time. To change it, edit the draft (this ends the approval), or take the time away with scheduledFor null.",
    "id",
  );
const noList = () =>
  fail(
    "list_not_found",
    "No list with this ID in your account. Check the ID and try again.",
    "listId",
  );
const noSegment = () =>
  fail(
    "segment_not_found",
    "No segment with this ID in your account. Check the ID and try again.",
    "segmentId",
  );
const noSender = () =>
  fail(
    "sender_not_found",
    "No sender with this ID in your account. Check the ID and try again.",
    "senderId",
  );

const summaryColumns = {
  id: broadcasts.id,
  name: broadcasts.name,
  senderId: broadcasts.senderId,
  subject: broadcasts.subject,
  listId: broadcasts.listId,
  segmentId: broadcasts.segmentId,
  scheduledFor: broadcasts.scheduledFor,
  scheduleApproved: sql<boolean>`${broadcasts.scheduleApprovalId} is not null`,
  wordsDeleted: sql<boolean>`${broadcasts.wordsDeletedAt} is not null`,
  status: broadcasts.status,
  revision: broadcasts.revision,
  createdAt: broadcasts.createdAt,
  updatedAt: broadcasts.updatedAt,
};
export const readColumns = {
  ...summaryColumns,
  bodyText: broadcasts.bodyText,
  bodyHtml: broadcasts.bodyHtml,
};

function checkName(value: string): { ok: true; name: string } | Failure {
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_BROADCAST_NAME_LENGTH) {
    return fail(
      "invalid_broadcast",
      `The name must be 1 to ${MAX_BROADCAST_NAME_LENGTH} characters. Change it and try again.`,
      "name",
    );
  }
  if (REFUSED_IN_LINE.test(name)) {
    return fail(
      "invalid_broadcast",
      "The name cannot have line breaks, control characters or characters that change the text direction. Remove them and try again.",
      "name",
    );
  }
  return { ok: true, name };
}

function checkSubject(value: string): { ok: true; subject: string } | Failure {
  const subject = value.trim();
  if (subject.length === 0 || subject.length > MAX_BROADCAST_SUBJECT_LENGTH) {
    return fail(
      "invalid_broadcast",
      `The subject must be 1 to ${MAX_BROADCAST_SUBJECT_LENGTH} characters. Change it and try again.`,
      "subject",
    );
  }
  if (REFUSED_IN_LINE.test(subject)) {
    return fail(
      "invalid_broadcast",
      "The subject cannot have line breaks, control characters or characters that change the text direction. Remove them and try again.",
      "subject",
    );
  }
  const problem = placeholderMessage(subject, "subject", true);
  if (problem !== null) return fail("invalid_broadcast", problem, "subject");
  return { ok: true, subject };
}

function checkText(value: string): { ok: true; text: string } | Failure {
  if (value.trim().length === 0 || value.length > MAX_BROADCAST_TEXT_LENGTH) {
    return fail(
      "invalid_broadcast",
      `The text must be 1 to ${MAX_BROADCAST_TEXT_LENGTH} characters. Change it and try again.`,
      "bodyText",
    );
  }
  if (REFUSED_IN_BODY.test(value)) {
    return fail(
      "invalid_broadcast",
      "The text cannot have control characters. Only line breaks and tabs are allowed. Remove them and try again.",
      "bodyText",
    );
  }
  const problem = placeholderMessage(value, "text", true);
  if (problem !== null) return fail("invalid_broadcast", problem, "bodyText");
  return { ok: true, text: value };
}

function checkHtml(value: string): { ok: true; html: string } | Failure {
  if (value.trim().length === 0 || value.length > MAX_BROADCAST_HTML_LENGTH) {
    return fail(
      "invalid_broadcast",
      `The HTML must be 1 to ${MAX_BROADCAST_HTML_LENGTH} characters, or null. Change it and try again.`,
      "bodyHtml",
    );
  }
  if (REFUSED_IN_BODY.test(value)) {
    return fail(
      "invalid_broadcast",
      "The HTML cannot have control characters. Only line breaks and tabs are allowed. Remove them and try again.",
      "bodyHtml",
    );
  }
  const problem = placeholderMessage(value, "HTML", true);
  if (problem !== null) return fail("invalid_broadcast", problem, "bodyHtml");
  return { ok: true, html: value };
}

export type CreateBroadcastDraftInput = {
  name: string;
  senderId: string;
  // The subject and the words. Leave them out to take them from `templateId` (D-125).
  subject?: string | undefined;
  bodyText?: string | undefined;
  bodyHtml?: string | null | undefined;
  // A template of the account. The draft gets a copy of its subject and words, for each one that
  // is not given here. A change to the template later does not change the draft.
  templateId?: string | undefined;
  // The list it goes to (D-103). Leave it out for every contact with a stored opt-in.
  listId?: string | null | undefined;
  // The segment it goes to (D-126). The draft gets a copy of the rule. It narrows the audience
  // more: a contact must be on the list (if any), and meet every condition of the rule.
  segmentId?: string | null | undefined;
  // When to send it (D-127): a time with a zone, such as 2026-12-01T09:00:00Z, in the future.
  scheduledFor?: string | null | undefined;
  // A repeat of the same key in the same account gives the first draft.
  idempotencyKey?: string | undefined;
};

// Says if a list is one of this account's. A list of another account is not.
async function listInAccount(
  db: Pick<Db, "select">,
  accountId: string,
  listId: string,
): Promise<boolean> {
  if (!LIST_ID.test(listId)) return false;
  const [row] = await db
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.accountId, accountId), eq(lists.id, listId)));
  return row !== undefined;
}

export type CreateBroadcastDraftResult =
  // `created` is false when the same Idempotency-Key already made this draft.
  { ok: true; created: boolean; broadcast: BroadcastRead } | Failure;

// Reads the send time of a call. Not given: no change. `null`: no time. A text: a time with a zone.
// A time that is not a time is refused, and so is one that has passed.
function readSendTime(
  value: string | null | undefined,
): { ok: true; time: Date | null | undefined } | Failure {
  if (value === undefined) return { ok: true, time: undefined };
  if (value === null) return { ok: true, time: null };
  const text = checkZonedTime(value);
  if (text === null) {
    return fail(
      "invalid_broadcast",
      "scheduledFor must be a time with a zone, such as 2026-12-01T09:00:00Z. Fix it and try again.",
      "scheduledFor",
    );
  }
  return { ok: true, time: new Date(text) };
}

const pastTime = () =>
  fail(
    "invalid_broadcast",
    "scheduledFor must be a time that has not come yet. Choose a later time.",
    "scheduledFor",
  );

const IDEMPOTENCY_CONSTRAINT = "broadcasts_account_id_idempotency_key_key";

function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const pg = cause as { code?: unknown; constraint_name?: unknown } | null;
  return pg?.code === "23505" && typeof pg.constraint_name === "string" ? pg.constraint_name : null;
}

// Makes a draft (D-101). It needs `broadcasts:write`. The draft says who it comes from, what the
// subject is and what the text is. It does not need a verified domain yet, so an agent can
// prepare while DNS waits: the check comes when a person is asked to approve the send. A draft
// sends nothing and does not need approval.
export async function createBroadcastDraftAs(
  db: Db,
  caller: KeyCaller,
  input: CreateBroadcastDraftInput,
): Promise<CreateBroadcastDraftResult> {
  if (!caller.scopes.includes("broadcasts:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };

  const name = checkName(input.name);
  if (!name.ok) return name;

  const { accountId } = caller;
  // A template gives the words that the call leaves out. They are checked like any other words.
  let fromTemplate: Awaited<ReturnType<typeof loadTemplate>> = null;
  if (input.templateId !== undefined) {
    fromTemplate = await loadTemplate(db, accountId, input.templateId);
    if (!fromTemplate) {
      return fail(
        "template_not_found",
        "No template with this ID in your account. Check the ID and try again.",
        "templateId",
      );
    }
  }
  const wantedSubject = input.subject ?? fromTemplate?.subject;
  if (wantedSubject === undefined) {
    return fail(
      "invalid_broadcast",
      "The subject is missing. Send a subject, or a templateId.",
      "subject",
    );
  }
  const wantedText = input.bodyText ?? fromTemplate?.bodyText;
  if (wantedText === undefined) {
    return fail(
      "invalid_broadcast",
      "The text is missing. Send bodyText, or a templateId.",
      "bodyText",
    );
  }
  const wantedHtml =
    input.bodyHtml === undefined ? (fromTemplate?.bodyHtml ?? null) : input.bodyHtml;
  const subject = checkSubject(wantedSubject);
  if (!subject.ok) return subject;
  const sendTime = readSendTime(input.scheduledFor);
  if (!sendTime.ok) return sendTime;
  if (sendTime.time && sendTime.time.getTime() <= Date.now()) return pastTime();
  const text = checkText(wantedText);
  if (!text.ok) return text;
  let html: string | null = null;
  if (wantedHtml !== null) {
    const checked = checkHtml(wantedHtml);
    if (!checked.ok) return checked;
    html = checked.html;
  }

  const key = input.idempotencyKey;
  const findByKey = async () => {
    if (key === undefined) return undefined;
    const [row] = await db
      .select(readColumns)
      .from(broadcasts)
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.idempotencyKey, key)));
    return row;
  };

  if (!SENDER_ID.test(input.senderId)) return noSender();
  const [sender] = await db
    .select({ id: senderIdentities.id })
    .from(senderIdentities)
    .where(and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, input.senderId)));
  if (!sender) return noSender();
  const listId = input.listId ?? null;
  if (listId !== null && !(await listInAccount(db, accountId, listId))) return noList();
  const segmentId = input.segmentId ?? null;
  const segment = segmentId === null ? null : await loadSegment(db, accountId, segmentId);
  if (segmentId !== null && !segment) return noSegment();

  const earlier = await findByKey();
  if (earlier) return { ok: true, created: false, broadcast: earlier };

  try {
    const row = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(broadcasts)
        .values({
          accountId,
          name: name.name,
          senderId: input.senderId,
          subject: subject.subject,
          bodyText: text.text,
          bodyHtml: html,
          listId,
          segmentId: segment?.id ?? null,
          audienceRule: segment?.rule ?? null,
          scheduledFor: sendTime.time ?? null,
          ...(key === undefined ? {} : { idempotencyKey: key }),
        })
        .returning(readColumns);
      if (!made) throw new Error("The draft was not saved.");
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "broadcast.created",
        targetType: "broadcast",
        targetId: made.id,
      });
      return made;
    });
    return { ok: true, created: true, broadcast: row };
  } catch (error) {
    // Two calls with the same key at the same moment: the second gets the first draft.
    if (uniqueViolation(error) === IDEMPOTENCY_CONSTRAINT) {
      const existing = await findByKey();
      if (existing) return { ok: true, created: false, broadcast: existing };
    }
    throw error;
  }
}

export type ListBroadcastsInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  status?: BroadcastStatus;
  // Only broadcasts of this sender (D-116). A sender of another account gives an empty page.
  senderId?: string;
  // Only broadcasts that go to this list (D-116). A list of another account gives an empty page.
  listId?: string;
  // Only drafts made at or after this time.
  since?: Date;
  // Only drafts made before this time.
  until?: Date;
  // Only broadcasts in this state of the send time (D-130). See `BROADCAST_SCHEDULE_FILTERS`.
  schedule?: BroadcastScheduleFilter;
};

// The states of a send time, to filter the list (D-130).
// - `none`: the broadcast has no send time.
// - `needs_approval`: a draft with a send time that no person approved yet.
// - `armed`: a draft with a send time that a person approved. The timed job sends it.
export const BROADCAST_SCHEDULE_FILTERS = ["none", "needs_approval", "armed"] as const;
export type BroadcastScheduleFilter = (typeof BROADCAST_SCHEDULE_FILTERS)[number];

function scheduleCondition(schedule: BroadcastScheduleFilter) {
  if (schedule === "none") return isNull(broadcasts.scheduledFor);
  const draft = eq(broadcasts.status, "draft");
  if (schedule === "armed") return and(draft, isNotNull(broadcasts.scheduleApprovalId));
  return and(draft, isNotNull(broadcasts.scheduledFor), isNull(broadcasts.scheduleApprovalId));
}

export type ListBroadcastsResult =
  { ok: true; broadcasts: BroadcastSummary[]; nextCursor: string | null } | Failure;

// Lists the broadcasts of the caller's account, newest first, one page at a time (D-101). It needs
// `broadcasts:read`. The list shows no body: read one broadcast to see its words. Reading is not
// written to the activity log (D-054).
export async function listBroadcastsAs(
  db: Db,
  caller: KeyCaller,
  input: ListBroadcastsInput,
): Promise<ListBroadcastsResult> {
  if (!caller.scopes.includes("broadcasts:read")) return readScope();
  const request = readPage(input, BROADCAST_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({ ...summaryColumns, createdAtText: timeText(broadcasts.createdAt) })
    .from(broadcasts)
    .where(
      and(
        eq(broadcasts.accountId, caller.accountId),
        input.status === undefined ? undefined : eq(broadcasts.status, input.status),
        input.senderId === undefined ? undefined : eq(broadcasts.senderId, input.senderId),
        input.listId === undefined ? undefined : eq(broadcasts.listId, input.listId),
        input.since === undefined ? undefined : gte(broadcasts.createdAt, input.since),
        input.until === undefined ? undefined : lt(broadcasts.createdAt, input.until),
        input.schedule === undefined ? undefined : scheduleCondition(input.schedule),
        after === null
          ? undefined
          : sql`(${broadcasts.createdAt}, ${broadcasts.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two drafts made in the same microsecond.
    .orderBy(desc(broadcasts.createdAt), desc(broadcasts.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    broadcasts: page.map(({ createdAtText: _time, ...broadcast }) => broadcast),
    nextCursor,
  };
}

export type GetBroadcastResult = { ok: true; broadcast: BroadcastRead } | Failure;

// Reads one broadcast of the caller's account, with its words (D-101). It needs `broadcasts:read`.
// A broadcast of another account gets the same answer as one that does not exist.
export async function getBroadcastAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string },
): Promise<GetBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:read")) return readScope();
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  const [row] = await db
    .select(readColumns)
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, caller.accountId), eq(broadcasts.id, input.broadcastId)));
  if (!row) return notFound();
  return { ok: true, broadcast: row };
}

export type UpdateBroadcastDraftInput = {
  broadcastId: string;
  name?: string | undefined;
  senderId?: string | undefined;
  subject?: string | undefined;
  bodyText?: string | undefined;
  // `null` takes the HTML away. Leave it out to keep it.
  bodyHtml?: string | null | undefined;
  // `null` sends it to every contact with a stored opt-in again. Leave it out to keep it.
  listId?: string | null | undefined;
  // `null` takes the segment away. A segment copies its rule again each time it is sent here, so
  // send the same ID again to take its newest rule. Leave it out to keep what the draft has.
  segmentId?: string | null | undefined;
  // `null` takes the time away. A change of the time, and any other change, makes a new revision
  // and ends an approved schedule. Leave it out to keep the time.
  scheduledFor?: string | null | undefined;
};

export type ChangeBroadcastResult =
  // `changed` is false when nothing was different. Nothing was written then, and the revision
  // stays, so an approval for it still holds.
  { ok: true; changed: boolean; broadcast: BroadcastRead } | Failure;

// Changes a draft (D-101). It needs `broadcasts:write`. Only the fields that are given change.
// A change makes a new revision, so an approval that a person gave for the old words does not
// cover the new ones. A broadcast that was discarded cannot change.
export async function updateBroadcastDraftAs(
  db: Db,
  caller: KeyCaller,
  input: UpdateBroadcastDraftInput,
): Promise<ChangeBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();

  const changes: Partial<{
    name: string;
    senderId: string;
    subject: string;
    bodyText: string;
    bodyHtml: string | null;
    listId: string | null;
    scheduledFor: Date | null;
  }> = {};
  const sendTime = readSendTime(input.scheduledFor);
  if (!sendTime.ok) return sendTime;
  if (
    input.segmentId !== undefined &&
    input.segmentId !== null &&
    !SEGMENT_ID.test(input.segmentId)
  ) {
    return noSegment();
  }
  if (input.name !== undefined) {
    const checked = checkName(input.name);
    if (!checked.ok) return checked;
    changes.name = checked.name;
  }
  if (input.subject !== undefined) {
    const checked = checkSubject(input.subject);
    if (!checked.ok) return checked;
    changes.subject = checked.subject;
  }
  if (input.bodyText !== undefined) {
    const checked = checkText(input.bodyText);
    if (!checked.ok) return checked;
    changes.bodyText = checked.text;
  }
  if (input.bodyHtml !== undefined) {
    if (input.bodyHtml === null) changes.bodyHtml = null;
    else {
      const checked = checkHtml(input.bodyHtml);
      if (!checked.ok) return checked;
      changes.bodyHtml = checked.html;
    }
  }
  if (input.senderId !== undefined) {
    if (!SENDER_ID.test(input.senderId)) return noSender();
    changes.senderId = input.senderId;
  }
  if (input.listId !== undefined) {
    if (input.listId !== null && !LIST_ID.test(input.listId)) return noList();
    changes.listId = input.listId;
  }
  if (sendTime.time !== undefined) changes.scheduledFor = sendTime.time;
  if (Object.keys(changes).length === 0 && input.segmentId === undefined) {
    return fail(
      "invalid_broadcast",
      "Send at least one field to change: name, senderId, subject, bodyText, bodyHtml, listId, segmentId or scheduledFor.",
    );
  }

  const { accountId } = caller;
  return db.transaction(async (tx): Promise<ChangeBroadcastResult> => {
    // The row is locked, so an edit and a request for approval cannot cross.
    const [before] = await tx
      .select(readColumns)
      .from(broadcasts)
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)))
      .for("update");
    if (!before) return notFound();
    if (before.status !== "draft") return notDraft();
    const sameTime = (a: Date | null, b: Date | null) =>
      (a?.getTime() ?? null) === (b?.getTime() ?? null);
    if (
      changes.scheduledFor &&
      !sameTime(changes.scheduledFor, before.scheduledFor) &&
      changes.scheduledFor.getTime() <= Date.now()
    ) {
      return pastTime();
    }

    if (changes.senderId !== undefined && changes.senderId !== before.senderId) {
      const [sender] = await tx
        .select({ id: senderIdentities.id })
        .from(senderIdentities)
        .where(
          and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, changes.senderId)),
        );
      if (!sender) return noSender();
    }

    if (
      changes.listId !== undefined &&
      changes.listId !== null &&
      changes.listId !== before.listId &&
      !(await listInAccount(tx, accountId, changes.listId))
    ) {
      return noList();
    }

    // The segment is read inside the transaction, with the draft locked. The draft gets the rule
    // as it is now.
    let segmentChange: { segmentId: string | null; audienceRule: SegmentRule | null } | null = null;
    if (input.segmentId !== undefined) {
      const [saved] = await tx
        .select({ rule: broadcasts.audienceRule })
        .from(broadcasts)
        .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)));
      if (input.segmentId === null) {
        if (before.segmentId !== null) segmentChange = { segmentId: null, audienceRule: null };
      } else {
        const segment = await loadSegment(tx, accountId, input.segmentId);
        if (!segment) return noSegment();
        const same = before.segmentId === segment.id && sameRule(saved?.rule, segment.rule);
        if (!same) segmentChange = { segmentId: segment.id, audienceRule: segment.rule };
      }
    }

    const different =
      segmentChange !== null ||
      (changes.name !== undefined && changes.name !== before.name) ||
      (changes.senderId !== undefined && changes.senderId !== before.senderId) ||
      (changes.subject !== undefined && changes.subject !== before.subject) ||
      (changes.bodyText !== undefined && changes.bodyText !== before.bodyText) ||
      (changes.bodyHtml !== undefined && changes.bodyHtml !== before.bodyHtml) ||
      (changes.listId !== undefined && changes.listId !== before.listId) ||
      (changes.scheduledFor !== undefined && !sameTime(changes.scheduledFor, before.scheduledFor));
    if (!different) return { ok: true, changed: false, broadcast: before };

    const [after] = await tx
      .update(broadcasts)
      .set({
        ...changes,
        ...(segmentChange ?? {}),
        // A change ends an approved schedule: the approval was for the old revision (D-127).
        scheduleApprovalId: null,
        revision: sql`${broadcasts.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)))
      .returning(readColumns);
    if (!after) return notFound();
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "broadcast.updated",
      targetType: "broadcast",
      targetId: after.id,
    });
    if (before.scheduleApproved) {
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "broadcast.schedule_ended",
        targetType: "broadcast",
        targetId: after.id,
      });
    }
    return { ok: true, changed: true, broadcast: after };
  });
}

// Drops a draft (D-101). It needs `broadcasts:write`. The row stays with the status `discarded`,
// so the activity log and any approval still point at it, and a discarded broadcast never sends.
// Safe to repeat.
export async function discardBroadcastAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string },
): Promise<ChangeBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  const { accountId } = caller;
  return db.transaction(async (tx): Promise<ChangeBroadcastResult> => {
    const [changed] = await tx
      .update(broadcasts)
      .set({ status: "discarded", updatedAt: new Date() })
      .where(
        and(
          eq(broadcasts.accountId, accountId),
          eq(broadcasts.id, input.broadcastId),
          eq(broadcasts.status, "draft"),
        ),
      )
      .returning(readColumns);
    if (changed) {
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "broadcast.discarded",
        targetType: "broadcast",
        targetId: changed.id,
      });
      return { ok: true, changed: true, broadcast: changed };
    }
    const [row] = await tx
      .select(readColumns)
      .from(broadcasts)
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)));
    if (!row) return notFound();
    // A broadcast that is sending cannot be dropped. Only a discarded one answers "no change".
    if (row.status !== "discarded") return notDraft();
    return { ok: true, changed: false, broadcast: row };
  });
}

// Pulls back an approved send time (D-130). It needs `broadcasts:write`. A draft that a person
// armed (D-127) goes back to a draft that has a time and no approval: the timed job will not send
// it. The change makes a new revision, so the old approval can never be used again, and a person
// must approve again before it can be armed. It sends nothing and uses no approval: stopping is
// the safe direction. The time and the words stay as they were. Safe to repeat: a draft that is
// not armed answers `changed: false`.
export async function pullBackSendTimeAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string },
): Promise<ChangeBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  const { accountId } = caller;
  return db.transaction(async (tx): Promise<ChangeBroadcastResult> => {
    // The row is locked, so the timed job and this call cannot cross: the job finds a draft that
    // is no longer armed, or this call finds a broadcast that already started.
    const [before] = await tx
      .select(readColumns)
      .from(broadcasts)
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)))
      .for("update");
    if (!before) return notFound();
    if (before.status !== "draft") return notDraft();
    if (!before.scheduleApproved) return { ok: true, changed: false, broadcast: before };
    const [after] = await tx
      .update(broadcasts)
      .set({
        scheduleApprovalId: null,
        revision: sql`${broadcasts.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)))
      .returning(readColumns);
    if (!after) return notFound();
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "broadcast.schedule_ended",
      targetType: "broadcast",
      targetId: after.id,
    });
    return { ok: true, changed: true, broadcast: after };
  });
}

// How many contacts a broadcast would reach today: the people with a stored opt-in who are not
// suppressed. An unsubscribe, a bounce and a complaint all keep marketing away (CLAUDE.md,
// rule 4). With a list, only the people on it count (D-103). The number is shown to the person
// who approves. The real list is made at send time.
async function countAudience(
  db: Pick<Db, "select">,
  accountId: string,
  listId: string | null,
  rule: SegmentRule | null,
): Promise<number> {
  // The audience of the draft, counted only where the rule is true. Without a rule, every row.
  const [row] = await db
    .select({
      people: sql<number>`count(*) filter (where ${audienceRule(rule) ?? sql`true`})`.mapWith(
        Number,
      ),
    })
    .from(contacts)
    .where(audienceCondition(accountId, listId));
  return row?.people ?? 0;
}

// The rule for who a broadcast reaches. The count above and the send (D-105) both use it, so the
// number that a person approved is the number that the send looks for.
export function audienceCondition(accountId: string, listId: string | null) {
  return and(
    eq(contacts.accountId, accountId),
    eq(contacts.subscriptionStatus, "subscribed"),
    listId === null
      ? undefined
      : sql`exists (
              select 1 from ${listMembers} lm
              where lm.account_id = ${contacts.accountId}
                and lm.contact_id = ${contacts.id}
                and lm.list_id = ${listId}
            )`,
    sql`not exists (
          select 1 from suppressions s
          where s.account_id = ${contacts.accountId} and s.email = ${contacts.email}
        )`,
  );
}

// The rule that a draft copied from a segment (D-126), as one more condition on the audience. All
// of its conditions must be true, on top of `audienceCondition`, which never goes away. `undefined`
// when the draft has no segment. The count and the send both use this one function.
export function audienceRule(rule: SegmentRule | null) {
  return rule === null ? undefined : ruleCondition(rule);
}

export type RequestBroadcastSendResult =
  | {
      ok: true;
      approvalId: string;
      approvalStatus: "pending" | "approved" | "rejected";
      // False when the same revision already had an open request. That request is returned.
      created: boolean;
      // How many people had a stored opt-in and no suppression when the request was made.
      recipients: number;
      broadcast: BroadcastRead;
    }
  | Failure;

// Asks a person to approve sending a draft (D-101, D-098). It needs `broadcasts:write`. This does
// not send: it only saves a request of kind `broadcast_send` for exactly this revision, and a
// person decides. The request is refused when the sender's domain is not verified or when nobody
// has a stored opt-in, so a person is never asked to approve something that cannot send. A key in
// the mode `blocked` may not ask. Asking again for the same revision gives the same request.
export async function requestBroadcastSendAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string },
): Promise<RequestBroadcastSendResult> {
  if (!caller.scopes.includes("broadcasts:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  if (!mayAskApproval(caller)) {
    return fail(
      "approval_required",
      "A broadcast send needs a person to approve it, and this API key cannot ask for approval. Ask a person to send it, or use a key that can ask.",
    );
  }

  const { accountId } = caller;
  const [row] = await db
    .select(readColumns)
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)));
  if (!row) return notFound();
  if (row.status !== "draft") return notDraft();
  if (row.scheduleApproved) return alreadyScheduled();
  if (row.scheduledFor && row.scheduledFor.getTime() <= Date.now()) return pastTime();

  const [domain] = await db
    .select({ status: domains.status })
    .from(senderIdentities)
    .innerJoin(
      domains,
      and(
        eq(domains.accountId, senderIdentities.accountId),
        eq(domains.id, senderIdentities.domainId),
      ),
    )
    .where(and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, row.senderId)));
  if (domain?.status !== "verified") {
    return fail(
      "sender_domain_not_verified",
      "The sending domain of this broadcast is not verified. Finish the domain setup, or choose another sender, then ask again.",
      "senderId",
    );
  }

  const [saved] = await db
    .select({ rule: broadcasts.audienceRule })
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, row.id)));
  const rule = saved?.rule == null ? null : savedRule(saved.rule);
  const recipients = await countAudience(db, accountId, row.listId, rule);
  if (recipients === 0) {
    return fail(
      "broadcast_no_recipients",
      "Nobody has a stored opt-in and no suppression, so there is nobody to send this to. Add subscribed contacts first.",
    );
  }

  let listName: string | null = null;
  if (row.listId !== null) {
    const [list] = await db
      .select({ name: lists.name })
      .from(lists)
      .where(and(eq(lists.accountId, accountId), eq(lists.id, row.listId)));
    listName = list?.name ?? null;
  }

  const asked = await openApproval(db, {
    accountId,
    actor: actorOf(caller),
    kind: "broadcast_send",
    subjectType: "broadcast",
    subjectId: `${row.id}.r${row.revision}`,
    summary: `Send the broadcast "${row.name}" (version ${row.revision})${
      row.scheduledFor === null ? "" : ` at ${row.scheduledFor.toISOString()}`
    } to ${recipients} ${
      recipients === 1 ? "person" : "people"
    } who opted in${listName === null ? "" : ` on the list "${listName}"`}${
      rule === null ? "" : ", who also match the rule of the segment"
    }.`,
  });
  if (!asked.ok) return asked;
  return {
    ok: true,
    approvalId: asked.approvalId,
    approvalStatus: asked.status,
    created: asked.created,
    recipients,
    broadcast: row,
  };
}
