import {
  activityLogEntries,
  and,
  broadcasts,
  contacts,
  type Db,
  desc,
  eq,
  gte,
  inArray,
  listMembers,
  lists,
  lt,
  sql,
} from "@altsend/db";
import { actorOf, asPerson, type KeyCaller, mayAskApproval } from "./api-keys.js";
import { openApproval, useApproval } from "./approvals.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import { checkWriteLimit } from "./key-control.js";
import type { ServiceError } from "./send-transactional.js";

// Lists of contacts (D-103). A list is a name for a group of people, so a broadcast can go to one
// group. A list holds NO consent: a person on a list is emailed by marketing only when they have a
// stored opt-in and are not suppressed (CLAUDE.md, rule 4). Adding a contact to a list does not
// change its status.
//
// Deleting a list goes through the approval gate (CLAUDE.md, rule 2): the first call saves a
// request and deletes nothing, and after a person approved it the same call deletes, once. The
// contacts stay. A list that a broadcast points at is kept.

export const MAX_LIST_NAME_LENGTH = 100;
// How many contacts one call adds to a list.
export const MAX_LIST_ADD = 1_000;

const LIST_ID = /^lst_[0-9A-Za-z]{24}$/;
const CONTACT_ID = /^ctc_[0-9A-Za-z]{24}$/;
const NAME_CONSTRAINT = "lists_account_id_name_lower_idx";
// A control character, or a character that changes the text direction. A name is one plain line.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
const REFUSED_IN_NAME = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export type ListSummary = {
  id: string;
  name: string;
  // How many contacts are on the list. It counts every contact on it, whatever its status.
  memberCount: number;
  createdAt: Date;
  updatedAt: Date;
};

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const writeScope = () =>
  fail("missing_scope", "This API key cannot change lists. Use a key with the lists:write scope.");
const readScope = () =>
  fail("missing_scope", "This API key cannot read lists. Use a key with the lists:read scope.");
const notFound = () =>
  fail("list_not_found", "No list with this ID. Check the ID and try again.", "id");
const nameTaken = () =>
  fail(
    "list_name_taken",
    "You already have a list with this name. Use another name, in any case.",
    "name",
  );
const noContact = (index: number) =>
  fail(
    "contact_not_found",
    "No contact with this ID in your account. Check the ID and try again. Nothing was added.",
    `contactIds.${index}`,
  );

class Rollback extends Error {
  constructor(readonly error: ServiceError) {
    super(error.code);
  }
}

function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const pg = cause as { code?: unknown; constraint_name?: unknown } | null;
  return pg?.code === "23505" && typeof pg.constraint_name === "string" ? pg.constraint_name : null;
}

const summaryColumns = {
  id: lists.id,
  name: lists.name,
  memberCount: sql<number>`(select count(*)::int from ${listMembers} where ${listMembers.listId} = ${lists.id})`,
  createdAt: lists.createdAt,
  updatedAt: lists.updatedAt,
};

function checkName(value: string): { ok: true; name: string } | Failure {
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_LIST_NAME_LENGTH) {
    return fail(
      "invalid_list",
      `The name must be 1 to ${MAX_LIST_NAME_LENGTH} characters. Change it and try again.`,
      "name",
    );
  }
  if (REFUSED_IN_NAME.test(name)) {
    return fail(
      "invalid_list",
      "The name cannot have line breaks, control characters or characters that change the text direction. Remove them and try again.",
      "name",
    );
  }
  return { ok: true, name };
}

async function readList(db: Pick<Db, "select">, accountId: string, listId: string) {
  const [row] = await db
    .select(summaryColumns)
    .from(lists)
    .where(and(eq(lists.accountId, accountId), eq(lists.id, listId)));
  return row;
}

export type CreateListResult =
  // `created` is false when a list with this name already existed. It is returned as it is.
  { ok: true; created: boolean; list: ListSummary } | Failure;

// Makes a list, or finds the one that has this name (D-103). It needs `lists:write`. Safe to
// repeat: the same name twice gives one list. The name is unique in an account, in any case.
export async function createListAs(
  db: Db,
  caller: KeyCaller,
  input: { name: string },
): Promise<CreateListResult> {
  if (!caller.scopes.includes("lists:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  const checked = checkName(input.name);
  if (!checked.ok) return checked;
  const { accountId } = caller;

  const made = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(lists)
      .values({ accountId, name: checked.name })
      .onConflictDoNothing()
      .returning({ id: lists.id });
    if (!row) return null;
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "list.created",
      targetType: "list",
      targetId: row.id,
    });
    return row.id;
  });
  if (made !== null) {
    const list = await readList(db, accountId, made);
    if (!list) throw new Error("List was not saved.");
    return { ok: true, created: true, list };
  }
  const [existing] = await db
    .select(summaryColumns)
    .from(lists)
    .where(and(eq(lists.accountId, accountId), sql`lower(${lists.name}) = lower(${checked.name})`));
  if (!existing) throw new Error("List was not found.");
  return { ok: true, created: false, list: existing };
}

export type ListListsInput = {
  limit?: number;
  cursor?: string;
  // Only lists made at or after this time.
  since?: Date;
  // Only lists made before this time.
  until?: Date;
};

export type ListListsResult =
  { ok: true; lists: ListSummary[]; nextCursor: string | null } | Failure;

// Lists the lists of the caller's account, newest first, one page at a time (D-103). It needs
// `lists:read`. Reading is not written to the activity log (D-054).
export async function listListsAs(
  db: Db,
  caller: KeyCaller,
  input: ListListsInput,
): Promise<ListListsResult> {
  if (!caller.scopes.includes("lists:read")) return readScope();
  const request = readPage(input, LIST_ID);
  if (!request.ok) return request;
  const { limit, after } = request;
  const rows = await db
    .select({ ...summaryColumns, createdAtText: timeText(lists.createdAt) })
    .from(lists)
    .where(
      and(
        eq(lists.accountId, caller.accountId),
        input.since === undefined ? undefined : gte(lists.createdAt, input.since),
        input.until === undefined ? undefined : lt(lists.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${lists.createdAt}, ${lists.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    .orderBy(desc(lists.createdAt), desc(lists.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    lists: page.map(({ createdAtText: _time, ...list }) => list),
    nextCursor,
  };
}

export type GetListResult = { ok: true; list: ListSummary } | Failure;

// Reads one list of the caller's account (D-103). It needs `lists:read`. A list of another
// account gets the same answer as one that does not exist.
export async function getListAs(
  db: Db,
  caller: KeyCaller,
  input: { listId: string },
): Promise<GetListResult> {
  if (!caller.scopes.includes("lists:read")) return readScope();
  if (!LIST_ID.test(input.listId)) return notFound();
  const list = await readList(db, caller.accountId, input.listId);
  return list ? { ok: true, list } : notFound();
}

export type RenameListResult =
  // `changed` is false when the list already had this name. Nothing was written then.
  { ok: true; changed: boolean; list: ListSummary } | Failure;

// Renames a list (D-103). It needs `lists:write`. The new name must be free, in any case. A change
// of case only is a change.
export async function renameListAs(
  db: Db,
  caller: KeyCaller,
  input: { listId: string; name: string },
): Promise<RenameListResult> {
  if (!caller.scopes.includes("lists:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!LIST_ID.test(input.listId)) return notFound();
  const checked = checkName(input.name);
  if (!checked.ok) return checked;
  const { accountId } = caller;
  try {
    const changed = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(lists)
        .set({ name: checked.name, updatedAt: new Date() })
        .where(
          and(
            eq(lists.accountId, accountId),
            eq(lists.id, input.listId),
            sql`${lists.name} <> ${checked.name}`,
          ),
        )
        .returning({ id: lists.id });
      if (!row) return false;
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "list.renamed",
        targetType: "list",
        targetId: row.id,
      });
      return true;
    });
    const list = await readList(db, accountId, input.listId);
    if (!list) return notFound();
    return { ok: true, changed, list };
  } catch (error) {
    if (uniqueViolation(error) === NAME_CONSTRAINT) return nameTaken();
    throw error;
  }
}

export type DeleteListResult =
  | { ok: true; outcome: "deleted"; listId: string }
  | { ok: true; outcome: "approval_pending"; listId: string; approvalId: string }
  | Failure;

const inUse = () =>
  fail(
    "list_in_use",
    "A broadcast uses this list, so it cannot be deleted. Keep it, or make a new broadcast without this list first.",
    "id",
  );

async function usedByBroadcast(
  db: Pick<Db, "select">,
  accountId: string,
  listId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: broadcasts.id })
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.listId, listId)))
    .limit(1);
  return row !== undefined;
}

// Deletes a list (D-103). It needs `lists:write`. Deleting data goes through the approval gate
// (CLAUDE.md, rule 2, D-098): the first call saves a request and deletes nothing. After an owner
// or an admin approved it, the same call deletes the list and its links to contacts, once. The
// contacts stay, with their status and their consent. A list that a broadcast points at is kept
// (`list_in_use`): the broadcast is the record of whom it went to.
export async function deleteListAs(
  db: Db,
  caller: KeyCaller,
  input: { listId: string },
): Promise<DeleteListResult> {
  if (!caller.scopes.includes("lists:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!LIST_ID.test(input.listId)) return notFound();
  const { accountId } = caller;
  const listId = input.listId;
  const row = await readList(db, accountId, listId);
  if (!row) return notFound();
  // A person is not asked to approve something that cannot happen.
  if (await usedByBroadcast(db, accountId, listId)) return inUse();
  const actor = actorOf(caller);

  try {
    const used = await db.transaction(async (tx) => {
      const approval = await useApproval(tx, {
        accountId,
        actor,
        kind: "delete_data",
        subjectType: "list",
        subjectId: listId,
      });
      if (!approval.ok) return false;
      // Checked again inside the transaction: a broadcast may have been made since. The rollback
      // gives the approval back.
      if (await usedByBroadcast(tx, accountId, listId)) throw new Rollback(inUse().error);
      await tx
        .delete(listMembers)
        .where(and(eq(listMembers.accountId, accountId), eq(listMembers.listId, listId)));
      const [gone] = await tx
        .delete(lists)
        .where(and(eq(lists.accountId, accountId), eq(lists.id, listId)))
        .returning({ id: lists.id });
      if (!gone) throw new Rollback(notFound().error);
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id,
        action: "list.deleted",
        targetType: "list",
        targetId: listId,
      });
      return true;
    });
    if (used) return { ok: true, outcome: "deleted", listId };
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }

  // A call at the same moment may have deleted the list with the approval just now.
  if (!(await readList(db, accountId, listId))) return notFound();

  // A key in the mode `blocked` never asks a person (D-100). The action is refused.
  if (!mayAskApproval(caller)) {
    return fail(
      "approval_required",
      "This action needs a person to approve it, and this API key cannot ask for approval. Ask a person to do it, or use a key that can ask.",
    );
  }

  const asked = await openApproval(db, {
    accountId,
    actor,
    kind: "delete_data",
    subjectType: "list",
    subjectId: listId,
    summary: `Delete the list "${row.name}" and its ${row.memberCount} links to contacts. The contacts stay.`,
  });
  if (!asked.ok) return asked;
  return { ok: true, outcome: "approval_pending", listId, approvalId: asked.approvalId };
}

export type AddListContactsResult =
  // `added` are new on the list. `existing` were on it already.
  { ok: true; added: number; existing: number } | Failure;

// Puts contacts on a list, by contact ID (D-103). It needs `lists:write`. 1 to `MAX_LIST_ADD`
// IDs. It is safe to repeat. Every ID is checked first: one ID that is not a contact of this
// account refuses the whole call, and nothing is added. It does not change a contact's status and
// it adds no consent.
export async function addListContactsAs(
  db: Db,
  caller: KeyCaller,
  input: { listId: string; contactIds: string[] },
): Promise<AddListContactsResult> {
  if (!caller.scopes.includes("lists:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!LIST_ID.test(input.listId)) return notFound();
  if (input.contactIds.length === 0 || input.contactIds.length > MAX_LIST_ADD) {
    return fail(
      "invalid_list_members",
      `Send 1 to ${MAX_LIST_ADD} contact IDs in one call. Split a bigger group into more than one call.`,
      "contactIds",
    );
  }
  for (const [index, id] of input.contactIds.entries()) {
    if (!CONTACT_ID.test(id)) return noContact(index);
  }
  const ids = [...new Set(input.contactIds)];
  const { accountId } = caller;
  const listId = input.listId;

  try {
    return await db.transaction(async (tx): Promise<AddListContactsResult> => {
      // The list is locked against a delete while the contacts are added.
      const [list] = await tx
        .select({ id: lists.id })
        .from(lists)
        .where(and(eq(lists.accountId, accountId), eq(lists.id, listId)))
        .for("share");
      if (!list) return notFound();
      const found = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.accountId, accountId), inArray(contacts.id, ids)));
      if (found.length !== ids.length) {
        const known = new Set(found.map((row) => row.id));
        return noContact(input.contactIds.findIndex((id) => !known.has(id)));
      }
      const inserted = await tx
        .insert(listMembers)
        .values(ids.map((contactId) => ({ accountId, listId, contactId })))
        .onConflictDoNothing()
        .returning({ contactId: listMembers.contactId });
      if (inserted.length > 0) {
        await tx.insert(activityLogEntries).values({
          accountId,
          actorType: "key",
          ...asPerson(caller),
          actorId: caller.keyId,
          action: "list.contacts_added",
          targetType: "list",
          targetId: listId,
        });
      }
      return { ok: true, added: inserted.length, existing: ids.length - inserted.length };
    });
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }
}

export type RemoveListContactResult =
  // `removed` is false when the contact was not on the list. Nothing was written then.
  { ok: true; removed: boolean } | Failure;

// Takes one contact off a list (D-103). It needs `lists:write`. It only removes the link: the
// contact stays, with its status and its consent. Safe to repeat. This is not a delete of data, so
// it needs no approval.
export async function removeListContactAs(
  db: Db,
  caller: KeyCaller,
  input: { listId: string; contactId: string },
): Promise<RemoveListContactResult> {
  if (!caller.scopes.includes("lists:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!LIST_ID.test(input.listId)) return notFound();
  if (!CONTACT_ID.test(input.contactId)) {
    return fail(
      "contact_not_found",
      "No contact with this ID. Check the ID and try again.",
      "contactId",
    );
  }
  const { accountId } = caller;
  const removed = await db.transaction(async (tx) => {
    const [gone] = await tx
      .delete(listMembers)
      .where(
        and(
          eq(listMembers.accountId, accountId),
          eq(listMembers.listId, input.listId),
          eq(listMembers.contactId, input.contactId),
        ),
      )
      .returning({ contactId: listMembers.contactId });
    if (!gone) return false;
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "list.contact_removed",
      targetType: "list",
      targetId: input.listId,
    });
    return true;
  });
  if (!removed && !(await readList(db, accountId, input.listId))) return notFound();
  return { ok: true, removed };
}

export type ListContactView = {
  id: string;
  email: string;
  subscriptionStatus: "never_subscribed" | "subscribed" | "unsubscribed";
};

export type ListListContactsInput = { listId: string; limit?: number; cursor?: string };

export type ListListContactsResult =
  { ok: true; contacts: ListContactView[]; nextCursor: string | null } | Failure;

// Lists the contacts on one list, newest link first, one page at a time (D-103). It needs
// `lists:read` AND `contacts:read`, because it shows addresses. Reading is not written to the
// activity log (D-054).
export async function listListContactsAs(
  db: Db,
  caller: KeyCaller,
  input: ListListContactsInput,
): Promise<ListListContactsResult> {
  if (!caller.scopes.includes("lists:read")) return readScope();
  if (!caller.scopes.includes("contacts:read")) {
    return fail(
      "missing_scope",
      "This API key cannot read contacts. Use a key with the contacts:read scope.",
    );
  }
  if (!LIST_ID.test(input.listId)) return notFound();
  const request = readPage(input, CONTACT_ID);
  if (!request.ok) return request;
  const { limit, after } = request;
  const { accountId } = caller;
  if (!(await readList(db, accountId, input.listId))) return notFound();
  const rows = await db
    .select({
      id: contacts.id,
      email: contacts.email,
      subscriptionStatus: contacts.subscriptionStatus,
      linkedAtText: timeText(listMembers.createdAt),
    })
    .from(listMembers)
    .innerJoin(
      contacts,
      and(eq(contacts.accountId, listMembers.accountId), eq(contacts.id, listMembers.contactId)),
    )
    .where(
      and(
        eq(listMembers.accountId, accountId),
        eq(listMembers.listId, input.listId),
        after === null
          ? undefined
          : sql`(${listMembers.createdAt}, ${listMembers.contactId}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    .orderBy(desc(listMembers.createdAt), desc(listMembers.contactId))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.linkedAtText, last.id) : null;
  return {
    ok: true,
    contacts: page.map(({ linkedAtText: _time, ...contact }) => contact),
    nextCursor,
  };
}

export type ListContactListsInput = { contactId: string; limit?: number; cursor?: string };

export type ListContactListsResult =
  { ok: true; lists: ListSummary[]; nextCursor: string | null } | Failure;

// Lists the lists that one contact is on, newest link first, one page at a time (D-116). It needs
// `contacts:read` AND `lists:read`. It shows list names and counts, no address. A contact of
// another account gets the same answer as one that does not exist. Reading is not written to the
// activity log (D-054).
export async function listContactListsAs(
  db: Db,
  caller: KeyCaller,
  input: ListContactListsInput,
): Promise<ListContactListsResult> {
  if (!caller.scopes.includes("contacts:read")) {
    return fail(
      "missing_scope",
      "This API key cannot read contacts. Use a key with the contacts:read scope.",
    );
  }
  if (!caller.scopes.includes("lists:read")) return readScope();
  const noSuchContact = () =>
    fail("contact_not_found", "No contact with this ID. Check the ID and try again.", "id");
  if (!CONTACT_ID.test(input.contactId)) return noSuchContact();
  const request = readPage(input, LIST_ID);
  if (!request.ok) return request;
  const { limit, after } = request;
  const { accountId } = caller;
  const [contact] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.accountId, accountId), eq(contacts.id, input.contactId)));
  if (!contact) return noSuchContact();
  const rows = await db
    .select({ ...summaryColumns, linkedAtText: timeText(listMembers.createdAt) })
    .from(listMembers)
    .innerJoin(
      lists,
      and(eq(lists.accountId, listMembers.accountId), eq(lists.id, listMembers.listId)),
    )
    .where(
      and(
        eq(listMembers.accountId, accountId),
        eq(listMembers.contactId, input.contactId),
        after === null
          ? undefined
          : sql`(${listMembers.createdAt}, ${listMembers.listId}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    .orderBy(desc(listMembers.createdAt), desc(listMembers.listId))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.linkedAtText, last.id) : null;
  return {
    ok: true,
    lists: page.map(({ linkedAtText: _time, ...list }) => list),
    nextCursor,
  };
}
