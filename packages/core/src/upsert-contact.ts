import { activityLogEntries, and, contacts, type Db, eq } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import {
  type ContactDetailsInput,
  checkContactDetails,
  newContactColumns,
} from "./contact-details.js";
import { applyDetails } from "./contact-update.js";
import { normalizeEmail } from "./email.js";
import { checkWriteLimit } from "./key-control.js";
import { MAX_CONSENT_NOTE_LENGTH, recordOptIn } from "./record-opt-in.js";
import type { ServiceError } from "./send-transactional.js";

export type UpsertContactInput = ContactDetailsInput & {
  email: string;
  // True means: this person agreed to marketing mail. It needs the `contacts:subscribe` scope and
  // a `consentNote`. False or missing leaves the status as it is. This route never unsubscribes.
  subscribe?: boolean;
  // How the person agreed, in a few words, such as "ticked the box on the sign-up page".
  consentNote?: string;
};

export type ContactView = {
  id: string;
  // The address as we store it: trimmed and in lower case.
  email: string;
  subscriptionStatus: "never_subscribed" | "subscribed" | "unsubscribed";
};

export type UpsertContactResult =
  { ok: true; contact: ContactView; created: boolean } | { ok: false; error: ServiceError };

const fail = (
  code: ServiceError["code"],
  message: string,
  field?: string,
): UpsertContactResult => ({
  ok: false,
  error: field === undefined ? { code, message } : { code, message, field },
});

// Adds a contact, or finds the one we have (D-056). It is safe to repeat: the same call twice
// gives one contact, and one consent row at most.
//
// - It needs the `contacts:write` scope. The account comes from the key.
// - A new contact starts as "never subscribed", the same as one that a transactional send makes.
//   Marketing goes only to contacts with a stored opt-in (CLAUDE.md, rule 4).
// - `subscribe: true` records a yes to marketing through `recordOptIn`, with the source `api`.
//   It needs the `contacts:subscribe` scope and a note, so every opt-in says how the person
//   agreed. All checks come first: a call that is refused changes nothing.
// - A suppressed address cannot be subscribed (`recipient_suppressed`). Nothing re-adds one.
// - It never unsubscribes, suppresses or deletes. Those have their own paths.
// - Details (D-124): `firstName`, `lastName` and `attributes` are saved with a new contact, and
//   change the ones of a contact that exists, only for the fields that are sent. `null` removes
//   one. They are checked first, with everything else, so a bad detail changes nothing.
// - A new contact is logged as `contact.created` by the key. The log holds IDs, never an address.
//
// Not done here yet: a limit on how many contacts one key can add, and the approval gate for an
// import of more than 1,000 (this call adds one).
export async function upsertContactAs(
  db: Db,
  caller: KeyCaller,
  input: UpsertContactInput,
): Promise<UpsertContactResult> {
  if (!caller.scopes.includes("contacts:write")) {
    return fail(
      "missing_scope",
      "This API key cannot write contacts. Use a key with the contacts:write scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  const subscribe = input.subscribe === true;
  if (subscribe && !caller.scopes.includes("contacts:subscribe")) {
    return fail(
      "missing_scope",
      "This API key cannot record consent. Use a key with the contacts:subscribe scope.",
    );
  }

  const email = normalizeEmail(input.email);
  if (email === null) {
    return fail("invalid_email", "The email address is not valid. Fix it and try again.", "email");
  }

  const note = input.consentNote?.trim() ?? "";
  if (subscribe) {
    if (note === "" || note.length > MAX_CONSENT_NOTE_LENGTH) {
      return fail(
        "invalid_note",
        `Say how this person agreed, in consentNote, in 1 to ${MAX_CONSENT_NOTE_LENGTH} characters.`,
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

  const checked = checkContactDetails(input);
  if (!checked.ok) return checked;
  const { details } = checked;
  const hasDetails =
    details.firstName !== undefined ||
    details.lastName !== undefined ||
    details.attributes !== undefined;

  const { accountId } = caller;
  const actor = { type: "key" as const, id: caller.keyId };

  const made = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(contacts)
      .values({ accountId, email, ...newContactColumns(details) })
      .onConflictDoNothing()
      .returning({ id: contacts.id });
    if (!row) {
      if (!hasDetails) return { created: false, error: null };
      const applied = await applyDetails(tx, accountId, { email }, details, actor);
      if (applied.ok) return { created: false, error: null };
      return {
        created: false,
        error: applied.error === "not_found" ? null : applied.error,
      };
    }
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: actor.type,
      actorId: actor.id,
      action: "contact.created",
      targetType: "contact",
      targetId: row.id,
    });
    return { created: true, error: null };
  });
  if (made.error) return { ok: false, error: made.error };
  const created = made.created;

  if (subscribe) {
    const opted = await recordOptIn(db, { accountId, actor, email, source: "api", note });
    if (!opted.ok) return { ok: false, error: opted.error };
  }

  const [contact] = await db
    .select({
      id: contacts.id,
      email: contacts.email,
      subscriptionStatus: contacts.subscriptionStatus,
    })
    .from(contacts)
    .where(and(eq(contacts.accountId, accountId), eq(contacts.email, email)));
  if (!contact) throw new Error("Contact was not saved.");
  return { ok: true, contact, created };
}
