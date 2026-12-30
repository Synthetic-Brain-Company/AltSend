import {
  activityLogEntries,
  and,
  consents,
  contacts,
  type Db,
  eq,
  inArray,
  listMembers,
  lists,
  messages,
  ne,
  suppressions,
} from "@altsend/db";
import { type KeyCaller, mayAskApproval } from "./api-keys.js";
import { openApproval, useApproval } from "./approvals.js";
import {
  type CheckedDetails,
  type ContactDetailsInput,
  checkContactDetails,
  newContactColumns,
} from "./contact-details.js";
import { normalizeEmail } from "./email.js";
import { checkWriteLimit } from "./key-control.js";
import { MAX_CONSENT_NOTE_LENGTH } from "./record-opt-in.js";
import type { ServiceError } from "./send-transactional.js";

// Changes to many contacts, or to the data of one (D-102). Both go through the approval gate
// (CLAUDE.md, rule 2, D-098) when they are big or cannot be undone:
//
//   - An import of more than `IMPORT_APPROVAL_THRESHOLD` contacts needs a person to approve it.
//   - Deleting a contact always needs a person to approve it.
//
// A key never approves. It asks, and a person who is an owner or an admin decides.

// An import above this many contacts needs approval (CLAUDE.md, rule 2). One import may hold at
// most `MAX_IMPORT_CONTACTS`. The request size limit (`MAX_REQUEST_BYTES`) can make it lower.
export const IMPORT_APPROVAL_THRESHOLD = 1_000;
export const MAX_IMPORT_CONTACTS = 10_000;
// How many rows one statement writes. It keeps a statement under the parameter limit of Postgres.
const CHUNK_SIZE = 1_000;

const CONTACT_ID = /^ctc_[0-9A-Za-z]{24}$/;
const LIST_ID = /^lst_[0-9A-Za-z]{24}$/;

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const checkedNothing: CheckedDetails = {
  firstName: undefined,
  lastName: undefined,
  attributes: undefined,
};

class Rollback extends Error {
  constructor(readonly error: ServiceError) {
    super(error.code);
  }
}

const BLOCKED_MESSAGE =
  "This action needs a person to approve it, and this API key cannot ask for approval. Ask a person to do it, or use a key that can ask.";

export type ImportContactsInput = {
  // A row may carry details (D-124). They are saved for a contact that is new. A contact that
  // exists is left as it is: change it with `PATCH /v1/contacts/{id}`.
  contacts: ({ email: string } & ContactDetailsInput)[];
  // True means: all of these people agreed to marketing mail. It needs the `contacts:subscribe`
  // scope and a `consentNote`. Suppressed addresses are skipped, never added.
  subscribe?: boolean | undefined;
  // How the people agreed, in a few words. One note for the whole import.
  consentNote?: string | undefined;
  // Also put every contact that was imported on this list (D-103). It needs `lists:write`. The
  // list must be one of this account's. It does not change any consent.
  listId?: string | undefined;
};

export type ImportContactsResult =
  | {
      ok: true;
      outcome: "imported";
      // How many different addresses were in the import.
      total: number;
      created: number;
      // Addresses that were already contacts. Their data is not changed, except that `subscribe`
      // marks them as opted in.
      existing: number;
      // How many were marked as opted in, with a consent row each.
      subscribed: number;
      // Suppressed addresses that were left out because `subscribe` was true.
      skippedSuppressed: number;
      // With `listId`: how many contacts are new on the list. A contact that was on it already is
      // not counted. Always 0 without a list.
      addedToList: number;
    }
  | { ok: true; outcome: "approval_pending"; approvalId: string; total: number }
  | Failure;

// What the same import looks like, whatever the order of the rows and the spelling of the
// addresses. An approval is for this fingerprint, so a person who approved one list cannot be
// made to import another. The list itself is not saved: the caller sends it again after the yes.
// `detailsKey` is the text of the details of the rows, so the same addresses with other names
// are another import (D-124).
async function hashImport(
  emails: string[],
  subscribe: boolean,
  note: string,
  listId: string | undefined,
  detailsKey: string,
): Promise<string> {
  const text = JSON.stringify([[...emails].sort(), subscribe, note, listId ?? null, detailsKey]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)]
    .slice(0, 16)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// The details of all rows as one text, the same for any order of the rows and of the fields.
function detailsKeyOf(rows: Map<string, CheckedDetails>): string {
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return JSON.stringify(
    [...rows.entries()]
      .sort(([a], [b]) => byText(a, b))
      .map(([email, details]) => [
        email,
        details.firstName ?? null,
        details.lastName ?? null,
        Object.entries(details.attributes ?? {}).sort(([a], [b]) => byText(a, b)),
      ]),
  );
}

// Imports contacts (D-102). It needs `contacts:write`, and `contacts:subscribe` for `subscribe`.
// All checks come first: an import with one bad address changes nothing. Up to
// `IMPORT_APPROVAL_THRESHOLD` addresses run at once. A bigger import goes through the approval
// gate: the first call saves a request and imports nothing, and after an owner or an admin
// approved it, the same call (same addresses, same options) imports, once.
//
// Safe to repeat: an address that is already a contact is left as it is. A new contact starts as
// "never subscribed". With `subscribe` a suppressed address is skipped, because nothing re-adds a
// suppressed address (CLAUDE.md, rule 4). The log holds one entry for the whole import and no
// address.
export async function importContactsAs(
  db: Db,
  caller: KeyCaller,
  input: ImportContactsInput,
): Promise<ImportContactsResult> {
  if (!caller.scopes.includes("contacts:write")) {
    return fail(
      "missing_scope",
      "This API key cannot write contacts. Use a key with the contacts:write scope.",
    );
  }
  const subscribe = input.subscribe === true;
  if (subscribe && !caller.scopes.includes("contacts:subscribe")) {
    return fail(
      "missing_scope",
      "This API key cannot record consent. Use a key with the contacts:subscribe scope.",
    );
  }
  const listId = input.listId;
  if (listId !== undefined && !caller.scopes.includes("lists:write")) {
    return fail(
      "missing_scope",
      "This API key cannot change lists. Use a key with the lists:write scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };

  if (input.contacts.length === 0 || input.contacts.length > MAX_IMPORT_CONTACTS) {
    return fail(
      "invalid_import",
      `An import needs 1 to ${MAX_IMPORT_CONTACTS} contacts. Split a bigger list into more than one import.`,
      "contacts",
    );
  }
  const note = input.consentNote?.trim() ?? "";
  if (subscribe) {
    if (note === "" || note.length > MAX_CONSENT_NOTE_LENGTH) {
      return fail(
        "invalid_note",
        `Say how these people agreed, in consentNote, in 1 to ${MAX_CONSENT_NOTE_LENGTH} characters.`,
        "consentNote",
      );
    }
  } else if (input.consentNote !== undefined) {
    return fail(
      "invalid_note",
      "consentNote is only used with subscribe: true. Remove it, or set subscribe to true.",
      "consentNote",
    );
  }

  // The first row of an address wins, so the same list in the same order gives the same import.
  const unique = new Map<string, CheckedDetails>();
  for (const [index, row] of input.contacts.entries()) {
    const email = normalizeEmail(row.email);
    if (email === null) {
      return fail(
        "invalid_email",
        `The email address at position ${index} is not valid. Fix it and try again. Nothing was imported.`,
        `contacts.${index}.email`,
      );
    }
    const checked = checkContactDetails(row);
    if (!checked.ok) {
      return {
        ok: false,
        error: {
          ...checked.error,
          message: `${checked.error.message} The problem is at position ${index}. Nothing was imported.`,
          field: `contacts.${index}.${checked.error.field ?? ""}`,
        },
      };
    }
    if (!unique.has(email)) unique.set(email, checked.details);
  }
  const emails = [...unique.keys()];
  const { accountId } = caller;
  const noList = () =>
    fail(
      "list_not_found",
      "No list with this ID in your account. Check the ID and try again. Nothing was imported.",
      "listId",
    );
  if (listId !== undefined) {
    if (!LIST_ID.test(listId)) return noList();
    const [list] = await db
      .select({ id: lists.id })
      .from(lists)
      .where(and(eq(lists.accountId, accountId), eq(lists.id, listId)));
    if (!list) return noList();
  }
  const actor = { type: "key" as const, id: caller.keyId };
  const needsApproval = emails.length > IMPORT_APPROVAL_THRESHOLD;
  const detailsKey = detailsKeyOf(unique);
  const fingerprint = (
    list: string[],
    withSubscribe: boolean,
    withNote: string,
    withListId: string | undefined,
  ) => hashImport(list, withSubscribe, withNote, withListId, detailsKey);
  const subjectId = needsApproval ? await fingerprint(emails, subscribe, note, listId) : "";

  const run = async (tx: Pick<Db, "select" | "insert" | "update">, approvalId: string | null) => {
    let created = 0;
    let existing = 0;
    let subscribed = 0;
    let skippedSuppressed = 0;
    let addedToList = 0;
    if (listId !== undefined) {
      // The list is locked against a delete while the contacts are added.
      const [list] = await tx
        .select({ id: lists.id })
        .from(lists)
        .where(and(eq(lists.accountId, accountId), eq(lists.id, listId)))
        .for("share");
      if (!list) throw new Rollback(noList().error);
    }
    for (let start = 0; start < emails.length; start += CHUNK_SIZE) {
      const chunk = emails.slice(start, start + CHUNK_SIZE);
      let eligible = chunk;
      if (subscribe) {
        const blocked = await tx
          .select({ email: suppressions.email })
          .from(suppressions)
          .where(and(eq(suppressions.accountId, accountId), inArray(suppressions.email, chunk)));
        const blockedSet = new Set(blocked.map((row) => row.email));
        skippedSuppressed += blockedSet.size;
        eligible = chunk.filter((email) => !blockedSet.has(email));
      }
      if (eligible.length === 0) continue;
      const inserted = await tx
        .insert(contacts)
        .values(
          eligible.map((email) => ({
            accountId,
            email,
            ...newContactColumns(unique.get(email) ?? checkedNothing),
          })),
        )
        .onConflictDoNothing()
        .returning({ id: contacts.id });
      created += inserted.length;
      existing += eligible.length - inserted.length;
      if (subscribe) {
        const changed = await tx
          .update(contacts)
          .set({ subscriptionStatus: "subscribed" })
          .where(
            and(
              eq(contacts.accountId, accountId),
              inArray(contacts.email, eligible),
              ne(contacts.subscriptionStatus, "subscribed"),
            ),
          )
          .returning({ id: contacts.id });
        if (changed.length > 0) {
          await tx.insert(consents).values(
            changed.map((row) => ({
              accountId,
              contactId: row.id,
              source: "import" as const,
              note,
            })),
          );
        }
        subscribed += changed.length;
      }
      if (listId !== undefined) {
        const ids = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.accountId, accountId), inArray(contacts.email, eligible)));
        const linked = await tx
          .insert(listMembers)
          .values(ids.map((row) => ({ accountId, listId, contactId: row.id })))
          .onConflictDoNothing()
          .returning({ contactId: listMembers.contactId });
        addedToList += linked.length;
      }
    }
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: actor.type,
      actorId: actor.id,
      action: "contact.imported",
      targetType: "contact_import",
      targetId: approvalId,
    });
    return { created, existing, subscribed, skippedSuppressed, addedToList };
  };

  // A list that was deleted at the same moment gives a rollback. The approval is given back.
  try {
    if (!needsApproval) {
      const counts = await db.transaction((tx) => run(tx, null));
      return { ok: true, outcome: "imported", total: emails.length, ...counts };
    }

    const done = await db.transaction(async (tx) => {
      const used = await useApproval(tx, {
        accountId,
        actor,
        kind: "contact_import",
        subjectType: "contact_import",
        subjectId,
      });
      if (!used.ok) return null;
      return run(tx, used.approvalId);
    });
    if (done !== null) return { ok: true, outcome: "imported", total: emails.length, ...done };
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }

  // A key in the mode `blocked` never asks a person (D-100). The import is refused.
  if (!mayAskApproval(caller)) return fail("approval_required", BLOCKED_MESSAGE);

  const asked = await openApproval(db, {
    accountId,
    actor,
    kind: "contact_import",
    subjectType: "contact_import",
    subjectId,
    summary: `Import ${emails.length} contacts${
      subscribe ? ", all marked as opted in" : ", not marked as opted in"
    }${listId === undefined ? "" : `, and put them on the list ${listId}`}. The list is sent again after the approval.`,
  });
  if (!asked.ok) return asked;
  return {
    ok: true,
    outcome: "approval_pending",
    approvalId: asked.approvalId,
    total: emails.length,
  };
}

export type DeleteContactResult =
  | { ok: true; outcome: "deleted"; contactId: string }
  | { ok: true; outcome: "approval_pending"; contactId: string; approvalId: string }
  | Failure;

const notFound = () =>
  fail("contact_not_found", "No contact with this ID. Check the ID and try again.", "id");
const hasHistory = () =>
  fail(
    "contact_has_history",
    "This contact has emails or a stored opt-in, so it cannot be deleted. Keep it, or ask for it to be suppressed so it is never emailed again.",
    "id",
  );

// Says if a contact has emails or a stored opt-in. Those rows are the record of what we did, so a
// contact with them is kept. The count is read with the same transaction as the delete.
async function historyOf(
  db: Pick<Db, "select">,
  accountId: string,
  contactId: string,
): Promise<boolean> {
  const [message] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.contactId, contactId)))
    .limit(1);
  if (message) return true;
  const [consent] = await db
    .select({ id: consents.id })
    .from(consents)
    .where(and(eq(consents.accountId, accountId), eq(consents.contactId, contactId)))
    .limit(1);
  return consent !== undefined;
}

// Deletes a contact (D-102). It needs `contacts:delete`. Deleting data goes through the approval
// gate (CLAUDE.md, rule 2): the first call saves a request and deletes nothing. After an owner or
// an admin approved it, the same call deletes the contact, once.
//
// Only a contact with no emails and no stored opt-in can be deleted, such as one made by a wrong
// import. Those rows are the record of what we sent and who agreed, so a contact that has them is
// kept (`contact_has_history`). A suppression for the address is never touched: nothing re-adds a
// suppressed address, and a deleted contact stays unreachable.
export async function deleteContactAs(
  db: Db,
  caller: KeyCaller,
  input: { contactId: string },
): Promise<DeleteContactResult> {
  if (!caller.scopes.includes("contacts:delete")) {
    return fail(
      "missing_scope",
      "This API key cannot delete contacts. Use a key with the contacts:delete scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!CONTACT_ID.test(input.contactId)) return notFound();
  const { accountId } = caller;
  const contactId = input.contactId;
  const exists = async () => {
    const [row] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.accountId, accountId), eq(contacts.id, contactId)));
    return row !== undefined;
  };
  if (!(await exists())) return notFound();
  // A person is not asked to approve something that cannot happen.
  if (await historyOf(db, accountId, contactId)) return hasHistory();
  const actor = { type: "key" as const, id: caller.keyId };

  try {
    const used = await db.transaction(async (tx) => {
      const approval = await useApproval(tx, {
        accountId,
        actor,
        kind: "delete_data",
        subjectType: "contact",
        subjectId: contactId,
      });
      if (!approval.ok) return false;
      // Checked again inside the transaction: an email may have been queued since. The rollback
      // gives the approval back.
      if (await historyOf(tx, accountId, contactId)) throw new Rollback(hasHistory().error);
      const [gone] = await tx
        .delete(contacts)
        .where(and(eq(contacts.accountId, accountId), eq(contacts.id, contactId)))
        .returning({ id: contacts.id });
      if (!gone) throw new Rollback(notFound().error);
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id,
        action: "contact.deleted",
        targetType: "contact",
        targetId: contactId,
      });
      return true;
    });
    if (used) return { ok: true, outcome: "deleted", contactId };
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }

  // A call at the same moment may have deleted the contact with the approval just now.
  if (!(await exists())) return notFound();

  // A key in the mode `blocked` never asks a person (D-100). The action is refused.
  if (!mayAskApproval(caller)) return fail("approval_required", BLOCKED_MESSAGE);

  const asked = await openApproval(db, {
    accountId,
    actor,
    kind: "delete_data",
    subjectType: "contact",
    subjectId: contactId,
    summary: `Delete the contact ${contactId}. Its address is erased and this cannot be undone.`,
  });
  if (!asked.ok) return asked;
  return { ok: true, outcome: "approval_pending", contactId, approvalId: asked.approvalId };
}
