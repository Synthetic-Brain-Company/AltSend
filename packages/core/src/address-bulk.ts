import { and, contacts, type Db, eq, inArray } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { normalizeEmail } from "./email.js";
import { checkWriteLimit } from "./key-control.js";
import type { ServiceError } from "./send-transactional.js";
import { suppressAddress } from "./suppress-address.js";

const CONTACT_ID = /^ctc_[0-9A-Za-z]{24}$/;

const missingScope = (message: string): { ok: false; error: ServiceError } => ({
  ok: false,
  error: { code: "missing_scope", message },
});

// The most addresses or contacts in one bulk call (D-111). Each one is its own small write, so the
// number is kept low enough for one request. A bigger group goes in more than one call.
export const MAX_BULK_ADDRESSES = 500;

export type BulkAddressResult =
  | {
      ok: true;
      // How many different addresses the call had.
      total: number;
      // How many were blocked for the first time.
      created: number;
      // How many were blocked already. A block is never narrowed, so these stay as they were. An
      // unsubscribe that was widened to all mail by a bulk block counts here too.
      alreadyBlocked: number;
    }
  | { ok: false; error: ServiceError };

// Blocks many addresses by hand in one call (D-111), as a block of one address does: the reason is
// `manual`, and all mail stops.
//
// - It needs the `contacts:write` scope. 1 to `MAX_BULK_ADDRESSES` addresses.
// - **All addresses are checked first.** One that is not valid refuses the whole call, names its
//   position, and blocks nothing.
// - Different spellings of one address count once.
// - Each address goes through `suppressAddress`, one at a time. The call is not one big
//   transaction. It is safe to repeat: if it stops half way, send the same call again and the
//   addresses that were done count as `alreadyBlocked`.
// - The activity log gets one entry for each new block, by the key, with IDs only.
export async function blockAddressesAs(
  db: Db,
  caller: KeyCaller,
  input: { emails: string[] },
): Promise<BulkAddressResult> {
  if (!caller.scopes.includes("contacts:write")) {
    return missingScope(
      "This API key cannot block addresses. Use a key with the contacts:write scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (input.emails.length === 0 || input.emails.length > MAX_BULK_ADDRESSES) {
    return {
      ok: false,
      error: {
        code: "invalid_import",
        message: `Send 1 to ${MAX_BULK_ADDRESSES} addresses in one call. Split a bigger list into more than one call.`,
        field: "emails",
      },
    };
  }
  const unique = new Set<string>();
  for (const [index, raw] of input.emails.entries()) {
    const email = normalizeEmail(raw);
    if (email === null) {
      return {
        ok: false,
        error: {
          code: "invalid_email",
          message: `The email address at position ${index} is not valid. Fix it and try again. Nothing was blocked.`,
          field: `emails.${index}`,
        },
      };
    }
    unique.add(email);
  }
  return suppressEach(db, caller, [...unique], "manual");
}

// Unsubscribes many contacts in one call (D-111), as an unsubscribe of one contact does: marketing
// stops, transactional mail still goes.
//
// - It needs the `contacts:write` scope. 1 to `MAX_BULK_ADDRESSES` contact IDs.
// - **All IDs are checked first.** An ID that is not one of this account's contacts refuses the
//   whole call with `contact_not_found`, names its position, and changes nothing. A contact of
//   another account gets the same answer as one that does not exist.
// - The same ID twice counts once. It is safe to repeat, in the same way as the bulk block.
export async function unsubscribeContactsAs(
  db: Db,
  caller: KeyCaller,
  input: { contactIds: string[] },
): Promise<BulkAddressResult> {
  if (!caller.scopes.includes("contacts:write")) {
    return missingScope(
      "This API key cannot unsubscribe contacts. Use a key with the contacts:write scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (input.contactIds.length === 0 || input.contactIds.length > MAX_BULK_ADDRESSES) {
    return {
      ok: false,
      error: {
        code: "invalid_import",
        message: `Send 1 to ${MAX_BULK_ADDRESSES} contact IDs in one call. Split a bigger group into more than one call.`,
        field: "contactIds",
      },
    };
  }
  const missing = (index: number): BulkAddressResult => ({
    ok: false,
    error: {
      code: "contact_not_found",
      message: `No contact with the ID at position ${index} in your account. Check the ID and try again. Nothing was changed.`,
      field: `contactIds.${index}`,
    },
  });
  for (const [index, id] of input.contactIds.entries()) {
    if (!CONTACT_ID.test(id)) return missing(index);
  }
  const ids = [...new Set(input.contactIds)];
  const found = await db
    .select({ id: contacts.id, email: contacts.email })
    .from(contacts)
    .where(and(eq(contacts.accountId, caller.accountId), inArray(contacts.id, ids)));
  const emailOf = new Map(found.map((row) => [row.id, row.email]));
  const emails: string[] = [];
  for (const [index, id] of input.contactIds.entries()) {
    const email = emailOf.get(id);
    if (email === undefined) return missing(index);
    emails.push(email);
  }
  return suppressEach(db, caller, [...new Set(emails)], "unsubscribe");
}

async function suppressEach(
  db: Db,
  caller: KeyCaller,
  emails: string[],
  reason: "manual" | "unsubscribe",
): Promise<BulkAddressResult> {
  let created = 0;
  let alreadyBlocked = 0;
  for (const email of emails) {
    const saved = await suppressAddress(db, {
      accountId: caller.accountId,
      actor: { type: "key", id: caller.keyId },
      email,
      reason,
    });
    if (!saved.ok) return saved;
    if (saved.alreadySuppressed) alreadyBlocked += 1;
    else created += 1;
  }
  return { ok: true, total: emails.length, created, alreadyBlocked };
}
