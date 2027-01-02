import {
  activityLogEntries,
  and,
  consents,
  contacts,
  type Db,
  eq,
  ne,
  suppressions,
} from "@altsend/db";
import { normalizeEmail } from "./email.js";
import type { Actor, ServiceError } from "./send-transactional.js";

export type ConsentSource = "api" | "form" | "import" | "dashboard";

export const MAX_CONSENT_NOTE_LENGTH = 500;

export type RecordOptInInput = {
  accountId: string;
  actor: Actor;
  email: string;
  source: ConsentSource;
  // Short text about how the person agreed. Never a message body.
  note?: string;
};

export type RecordOptInResult =
  | { ok: true; contactId: string; consentId: string | null; alreadySubscribed: boolean }
  | { ok: false; error: ServiceError };

// Stores a person's yes to marketing mail. Marketing goes only to contacts with this.
// It creates the contact if needed, marks it subscribed, saves one consent row and logs it.
// It is safe to call twice: a contact that is already subscribed gets no second row.
// A suppressed address is refused. Nothing re-adds a suppressed address.
// The activity log names rows by ID and never holds an address.
//
// Who may call this is checked by `upsertContactAs`.
//
// Not done here yet: proof of double opt-in. See D-008.
export async function recordOptIn(db: Db, input: RecordOptInInput): Promise<RecordOptInResult> {
  const email = normalizeEmail(input.email);
  if (email === null) {
    return {
      ok: false,
      error: {
        code: "invalid_email",
        message: "The email address is not valid. Fix it and try again.",
        field: "email",
      },
    };
  }

  const note = input.note?.trim() || null;
  if (note !== null && note.length > MAX_CONSENT_NOTE_LENGTH) {
    return {
      ok: false,
      error: {
        code: "invalid_note",
        message: `The note is too long. Use ${MAX_CONSENT_NOTE_LENGTH} characters or fewer.`,
        field: "note",
      },
    };
  }

  const { accountId, actor, source } = input;

  return db.transaction(async (tx): Promise<RecordOptInResult> => {
    const [suppressed] = await tx
      .select({ id: suppressions.id })
      .from(suppressions)
      .where(and(eq(suppressions.accountId, accountId), eq(suppressions.email, email)));
    if (suppressed) {
      return {
        ok: false,
        error: {
          code: "recipient_suppressed",
          message: "This address is on the suppression list, so it cannot be added to marketing.",
          field: "email",
        },
      };
    }

    await tx.insert(contacts).values({ accountId, email }).onConflictDoNothing();
    const [contact] = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.accountId, accountId), eq(contacts.email, email)));
    if (!contact) throw new Error("Contact was not saved.");

    // Only the call that really changes the status saves a consent row.
    // A second call at the same time waits for the first, then sees no change.
    const [changed] = await tx
      .update(contacts)
      .set({ subscriptionStatus: "subscribed" })
      .where(and(eq(contacts.id, contact.id), ne(contacts.subscriptionStatus, "subscribed")))
      .returning({ id: contacts.id });
    if (!changed) {
      return { ok: true, contactId: contact.id, consentId: null, alreadySubscribed: true };
    }

    const [consent] = await tx
      .insert(consents)
      .values({ accountId, contactId: contact.id, source, note })
      .returning({ id: consents.id });
    if (!consent) throw new Error("Consent was not saved.");

    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: actor.type,
      actorId: actor.id ?? null,
      action: "contact.subscribed",
      targetType: "consent",
      targetId: consent.id,
    });

    return { ok: true, contactId: contact.id, consentId: consent.id, alreadySubscribed: false };
  });
}
