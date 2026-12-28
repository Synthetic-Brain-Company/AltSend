import { and, contacts, type Db, eq, messages } from "@altsend/db";
import type { ServiceError } from "./send-transactional.js";
import { suppressAddress } from "./suppress-address.js";

// What the unsubscribe page needs to know about one email (D-051).
export type UnsubscribeTarget = {
  accountId: string;
  // The address the email went to. It is used to suppress the address and is never shown or logged.
  email: string;
  // Who the email came from, for the page: the from name, or the from address when there is no name.
  sender: string;
};

// Finds the account, the address and the sender of one email, from the email's ID alone. The
// caller has already checked the signed link, so the ID is proof that the person got this email
// (D-024). Everything after this is scoped to the account that this email belongs to.
// Gives `null` when there is no such email, or when its contact is gone.
export async function findUnsubscribeTarget(
  db: Db,
  messageId: string,
): Promise<UnsubscribeTarget | null> {
  const [row] = await db
    .select({
      accountId: messages.accountId,
      email: contacts.email,
      fromName: messages.fromName,
      fromAddress: messages.fromAddress,
    })
    .from(messages)
    .innerJoin(
      contacts,
      and(eq(contacts.accountId, messages.accountId), eq(contacts.id, messages.contactId)),
    )
    .where(eq(messages.id, messageId));
  if (row === undefined) return null;
  const name = row.fromName?.trim() ?? "";
  return {
    accountId: row.accountId,
    email: row.email,
    sender: name === "" ? row.fromAddress : name,
  };
}

export type UnsubscribeByMessageResult =
  { ok: true; sender: string } | { ok: false; error: ServiceError };

// Stops marketing mail to the person who got this email, from this sender (this account) only.
// It uses `suppressAddress` with the reason `unsubscribe`, so the rules are the same as for any
// unsubscribe (D-017): marketing only, a password reset still arrives, a bounce stays wider, and a
// second call changes nothing. Every step goes in the activity log by ID.
//
// The actor is `system`, because the person who clicked is not a user of ours. There is no actor
// type for a recipient. The log names the suppression and the contact by ID, never the address.
export async function unsubscribeByMessage(
  db: Db,
  messageId: string,
): Promise<UnsubscribeByMessageResult> {
  const target = await findUnsubscribeTarget(db, messageId);
  if (target === null) {
    return {
      ok: false,
      error: {
        code: "message_not_found",
        message: "No such email. Check the link and try again.",
        field: "messageId",
      },
    };
  }
  const result = await suppressAddress(db, {
    accountId: target.accountId,
    actor: { type: "system" },
    email: target.email,
    reason: "unsubscribe",
  });
  if (!result.ok) return result;
  return { ok: true, sender: target.sender };
}
