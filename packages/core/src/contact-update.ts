import { activityLogEntries, and, contacts, type Db, eq } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import {
  type CheckedDetails,
  type ContactDetailsInput,
  checkContactDetails,
  mergeAttributes,
} from "./contact-details.js";
import { checkWriteLimit } from "./key-control.js";
import type { ContactRead } from "./read-contacts.js";
import type { ServiceError } from "./send-transactional.js";

const CONTACT_ID = /^ctc_[0-9A-Za-z]{24}$/;

type Tx = Pick<Db, "select" | "update" | "insert">;

// What is different. It decides if anything is written. It is never logged: the log holds the ID of
// the contact and no value.
type Changed = { names: boolean; attributes: boolean };

// Writes the details to a contact that exists, inside the transaction `tx` (D-124). The row is
// locked first, so two calls at once both merge into the latest fields. Only what is different is
// written, and nothing is logged when nothing is different, so a repeat is free.
export async function applyDetails(
  tx: Tx,
  accountId: string,
  where: { id: string } | { email: string },
  details: CheckedDetails,
  actor: { type: "key"; id: string },
): Promise<
  | { ok: true; changed: boolean; contactId: string }
  | { ok: false; error: ServiceError | "not_found" }
> {
  const match = "id" in where ? eq(contacts.id, where.id) : eq(contacts.email, where.email);
  const [row] = await tx
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      attributes: contacts.attributes,
    })
    .from(contacts)
    .where(and(eq(contacts.accountId, accountId), match))
    .for("update");
  if (!row) return { ok: false, error: "not_found" };

  const firstName = details.firstName === undefined ? row.firstName : details.firstName;
  const lastName = details.lastName === undefined ? row.lastName : details.lastName;
  const merged = mergeAttributes(row.attributes, details.attributes);
  if (merged.error) return { ok: false, error: merged.error };

  const changed: Changed = {
    names: firstName !== row.firstName || lastName !== row.lastName,
    attributes: JSON.stringify(sorted(merged.next)) !== JSON.stringify(sorted(row.attributes)),
  };
  if (!changed.names && !changed.attributes) return { ok: true, changed: false, contactId: row.id };

  await tx
    .update(contacts)
    .set({ firstName, lastName, attributes: merged.next })
    .where(and(eq(contacts.accountId, accountId), eq(contacts.id, row.id)));
  await tx.insert(activityLogEntries).values({
    accountId,
    actorType: actor.type,
    actorId: actor.id,
    action: "contact.updated",
    targetType: "contact",
    targetId: row.id,
  });
  return { ok: true, changed: true, contactId: row.id };
}

const sorted = (value: Record<string, string>) =>
  Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export type ChangeContactInput = ContactDetailsInput & { contactId: string };

export type ChangeContactResult =
  { ok: true; contact: ContactRead; changed: boolean } | { ok: false; error: ServiceError };

const notFound = (): ChangeContactResult => ({
  ok: false,
  error: {
    code: "contact_not_found",
    message: "No contact with this ID. Check the ID and try again.",
    field: "id",
  },
});

// Changes the first name, the last name or the fields of one contact (D-124). It needs the
// `contacts:write` scope, and the account comes from the key. A `null` removes a detail, and a
// detail that is left out stays. It never changes the address, the consent or the suppression of a
// contact: those have their own paths. A repeat of the same call changes and logs nothing. The log
// gets `contact.updated` with the ID of the contact and no value.
export async function changeContactDetailsAs(
  db: Db,
  caller: KeyCaller,
  input: ChangeContactInput,
): Promise<ChangeContactResult> {
  if (!caller.scopes.includes("contacts:write")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot write contacts. Use a key with the contacts:write scope.",
      },
    };
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!CONTACT_ID.test(input.contactId)) return notFound();
  const checked = checkContactDetails(input);
  if (!checked.ok) return checked;

  const { accountId } = caller;
  const result = await db.transaction((tx) =>
    applyDetails(tx, accountId, { id: input.contactId }, checked.details, {
      type: "key",
      id: caller.keyId,
    }),
  );
  if (!result.ok)
    return result.error === "not_found" ? notFound() : { ok: false, error: result.error };

  const [contact] = await db
    .select({
      id: contacts.id,
      email: contacts.email,
      subscriptionStatus: contacts.subscriptionStatus,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      attributes: contacts.attributes,
      createdAt: contacts.createdAt,
    })
    .from(contacts)
    .where(and(eq(contacts.accountId, accountId), eq(contacts.id, input.contactId)));
  if (!contact) return notFound();
  return { ok: true, contact, changed: result.changed };
}
