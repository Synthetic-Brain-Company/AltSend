import { and, contacts, type Db, eq, suppressions } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { normalizeEmail } from "./email.js";
import { checkWriteLimit } from "./key-control.js";
import type { SuppressionRead } from "./list-suppressions.js";
import type { ServiceError } from "./send-transactional.js";
import { suppressAddress } from "./suppress-address.js";

const CONTACT_ID = /^ctc_[0-9A-Za-z]{24}$/;

const missingScope = (message: string): { ok: false; error: ServiceError } => ({
  ok: false,
  error: { code: "missing_scope", message },
});

async function readSuppression(
  db: Db,
  accountId: string,
  suppressionId: string,
): Promise<SuppressionRead> {
  const [row] = await db
    .select({
      id: suppressions.id,
      email: suppressions.email,
      reason: suppressions.reason,
      scope: suppressions.scope,
      createdAt: suppressions.createdAt,
    })
    .from(suppressions)
    .where(and(eq(suppressions.accountId, accountId), eq(suppressions.id, suppressionId)));
  if (!row) throw new Error("Suppression was not saved.");
  return row;
}

export type BlockAddressResult =
  { ok: true; suppression: SuppressionRead; created: boolean } | { ok: false; error: ServiceError };

// Blocks all mail to one address, by hand (D-108). The reason is `manual` and the scope is `all`:
// transactional and marketing both stop. It is safe to repeat. An address that is already blocked
// stays blocked, and an earlier unsubscribe widens to all mail (see `suppressAddress`).
//
// - It needs the `contacts:write` scope. The account comes from the key.
// - It only adds a block. No route, key or tool removes one: nothing re-adds a suppressed address.
// - The activity log names the row by ID, never by address, and the actor is the key.
export async function blockAddressAs(
  db: Db,
  caller: KeyCaller,
  input: { email: string },
): Promise<BlockAddressResult> {
  if (!caller.scopes.includes("contacts:write")) {
    return missingScope(
      "This API key cannot block addresses. Use a key with the contacts:write scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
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
  const saved = await suppressAddress(db, {
    accountId: caller.accountId,
    actor: { type: "key", id: caller.keyId },
    email,
    reason: "manual",
  });
  if (!saved.ok) return saved;
  return {
    ok: true,
    suppression: await readSuppression(db, caller.accountId, saved.suppressionId),
    created: !saved.alreadySuppressed,
  };
}

export type UnsubscribeContactResult =
  { ok: true; suppression: SuppressionRead; created: boolean } | { ok: false; error: ServiceError };

// Unsubscribes one contact on request (D-108), for a customer whose own system got the request.
// It stops marketing only: transactional mail still goes. It is safe to repeat.
//
// - It needs the `contacts:write` scope.
// - A contact of another account, and an ID that cannot be one of ours, give `contact_not_found`.
// - It never widens a block: a contact that is already blocked for all mail stays blocked.
export async function unsubscribeContactAs(
  db: Db,
  caller: KeyCaller,
  input: { contactId: string },
): Promise<UnsubscribeContactResult> {
  if (!caller.scopes.includes("contacts:write")) {
    return missingScope(
      "This API key cannot unsubscribe contacts. Use a key with the contacts:write scope.",
    );
  }
  const notFound: UnsubscribeContactResult = {
    ok: false,
    error: {
      code: "contact_not_found",
      message: "No contact with this ID. Check the ID and try again.",
      field: "id",
    },
  };
  if (!CONTACT_ID.test(input.contactId)) return notFound;
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };

  const [contact] = await db
    .select({ email: contacts.email })
    .from(contacts)
    .where(and(eq(contacts.accountId, caller.accountId), eq(contacts.id, input.contactId)));
  if (!contact) return notFound;

  const saved = await suppressAddress(db, {
    accountId: caller.accountId,
    actor: { type: "key", id: caller.keyId },
    email: contact.email,
    reason: "unsubscribe",
  });
  if (!saved.ok) return saved;
  return {
    ok: true,
    suppression: await readSuppression(db, caller.accountId, saved.suppressionId),
    created: !saved.alreadySuppressed,
  };
}
