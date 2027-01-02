import {
  activityLogEntries,
  and,
  contacts,
  type Db,
  domains,
  eq,
  isNull,
  messages,
  senderIdentities,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { checkSenderDomain } from "@altsend/safeguards";
import { type BodyStore, isEmptyBody } from "./body-store.js";
import { domainOf, normalizeEmail } from "./email.js";
import { checkReplyTo, checkTags } from "./email-options.js";
import { loadSenderDomainConfig } from "./load-sender-domain-config.js";

export type Actor = { type: "person" | "agent" | "key" | "system"; id?: string };

export type SendTransactionalInput = {
  accountId: string;
  actor: Actor;
  // Who the email comes from. Give a plain address in `from`, or a sender identity in
  // `senderId` (D-020, D-021). Give one of them, not both.
  from?: string | undefined;
  senderId?: string | undefined;
  to: string;
  // Where a reply goes (D-134). One plain address. Without it, a reply goes to the from address.
  replyTo?: string | undefined;
  // Words that group emails, such as `receipt` (D-134). At most 5.
  tags?: readonly string[] | undefined;
  subject: string;
  // The body. Give text, html or both. It is saved in the body store, not in Postgres (D-031).
  text?: string | undefined;
  html?: string | undefined;
  // The same key in the same account is the same send.
  idempotencyKey?: string;
};

export type SendTransactionalDeps = {
  // Where the body is saved. Only `put` is used here.
  bodies: Pick<BodyStore, "put">;
};

// One error shape for every door: { code, message, field }. Codes are stable.
export type ServiceError = {
  code:
    | "invalid_email"
    | "invalid_subject"
    | "invalid_reply_to"
    | "invalid_tags"
    | "invalid_body"
    | "invalid_note"
    | "invalid_name"
    | "invalid_attributes"
    | "invalid_event"
    | "invalid_template"
    | "invalid_template_values"
    | "template_not_found"
    | "invalid_segment"
    | "segment_not_found"
    | "invalid_from_name"
    | "invalid_cursor"
    | "invalid_limit"
    | "invalid_window"
    | "invalid_month"
    | "server_misconfigured"
    | "invalid_sender"
    | "sender_not_found"
    | "sender_not_on_domain"
    | "sender_exists"
    | "sender_in_use"
    | "message_not_found"
    | "suppression_not_found"
    | "activity_not_found"
    | "event_not_found"
    | "pause_not_found"
    | "contact_not_found"
    | "domain_not_found"
    | "stream_paused"
    | "sender_domain_not_allowed"
    | "sender_domain_not_found"
    | "sender_domain_not_verified"
    | "recipient_suppressed"
    | "invalid_key"
    | "invalid_key_name"
    | "invalid_scopes"
    | "invalid_approval_mode"
    | "invalid_key_limit"
    | "key_paused"
    | "key_limit_reached"
    | "key_not_found"
    | "key_expired"
    | "key_not_active"
    | "invalid_key_expiry"
    | "invalid_list"
    | "list_not_found"
    | "list_name_taken"
    | "list_in_use"
    | "segment_in_use"
    | "invalid_list_members"
    | "invalid_import"
    | "contact_has_history"
    | "invalid_merge"
    | "invalid_broadcast"
    | "broadcast_not_found"
    | "broadcast_not_draft"
    | "broadcast_scheduled"
    | "broadcast_words_deleted"
    | "broadcast_not_sending"
    | "broadcast_no_recipients"
    | "invalid_domain"
    | "domain_taken"
    | "domain_service_unavailable"
    | "approval_not_found"
    | "approval_already_decided"
    | "approval_required"
    | "invalid_approval"
    | "member_not_found"
    | "invalid_role"
    | "last_owner"
    | "invite_not_found"
    | "invite_already_used"
    | "already_member"
    | "too_many_invites"
    | "key_already_created"
    | "missing_scope"
    | "missing_role";
  message: string;
  field?: string;
};

export type SendTransactionalResult =
  | { ok: true; messageId: string; contactId: string; duplicate: boolean }
  | { ok: false; error: ServiceError };

const IDEMPOTENCY_CONSTRAINT = "messages_account_id_idempotency_key_key";

function fail(
  code: ServiceError["code"],
  message: string,
  field?: string,
): SendTransactionalResult {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

// Returns the name of the constraint when this is a Postgres unique violation, else null.
function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const pg = cause as { code?: unknown; constraint_name?: unknown } | null;
  return pg?.code === "23505" && typeof pg.constraint_name === "string" ? pg.constraint_name : null;
}

async function findByKey(db: Pick<Db, "select">, accountId: string, key: string) {
  const [row] = await db
    .select({ id: messages.id, contactId: messages.contactId })
    .from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.idempotencyKey, key)));
  return row;
}

// Accepts one transactional email: checks it, saves it as queued, and logs it.
// It does not call SES and does not wait on anything outside Postgres.
// Only a bad address, a free-mailbox or unverified sender, a suppressed recipient or this
// stream's own pause stops it. A sender identity gives the same answers as a plain address.
// Plans, contact limits and marketing rules never do.
//
// The body is saved in the body store inside the same transaction, after the message row.
// If the save fails, nothing is kept: no message, no contact, no log entry. If the database
// then fails to commit, a body stays in the store with no message. It is never read.
// A repeat of the same idempotency key returns the first message and writes no body.
//
// Who may call this is checked by the `As` function in `send-transactional-as.ts`. The API door
// puts the message on the queue after this saves it.
export async function sendTransactional(
  db: Db,
  input: SendTransactionalInput,
  deps: SendTransactionalDeps,
): Promise<SendTransactionalResult> {
  const { accountId, actor, idempotencyKey, senderId } = input;
  if ((input.from === undefined) === (senderId === undefined)) {
    return fail(
      "invalid_sender",
      "Give either a from address or a sender, not both and not neither. Fix it and try again.",
      "senderId",
    );
  }

  let from: string | null = null;
  if (input.from !== undefined) {
    from = normalizeEmail(input.from);
    if (from === null) {
      return fail(
        "invalid_email",
        "The from address is not a valid email address. Fix it and try again.",
        "from",
      );
    }
  }
  const to = normalizeEmail(input.to);
  if (to === null) {
    return fail(
      "invalid_email",
      "The to address is not a valid email address. Fix it and try again.",
      "to",
    );
  }
  // The options come after the address and before anything is read from the database.
  let replyTo: string | null = null;
  if (input.replyTo !== undefined) {
    const checked = checkReplyTo(input.replyTo);
    if (!checked.ok) return { ok: false, error: checked.error };
    replyTo = checked.value;
  }
  let tags: string[] = [];
  if (input.tags !== undefined) {
    const checked = checkTags(input.tags);
    if (!checked.ok) return { ok: false, error: checked.error };
    tags = checked.value;
  }
  const subject = input.subject.trim();
  if (subject === "") {
    return fail("invalid_subject", "The subject is empty. Add a subject and try again.", "subject");
  }
  if (isEmptyBody({ text: input.text, html: input.html })) {
    return fail(
      "invalid_body",
      "The email has no body. Add a text body or an HTML body and try again.",
      "text",
    );
  }

  // The free-mailbox list comes from the database on each send, so no caller can pass a wrong one
  // (D-028). An empty list throws: that is a setup mistake and it must not let a free mailbox send.
  const config = await loadSenderDomainConfig(db);
  if (from !== null && !checkSenderDomain(domainOf(from), config).ok) {
    return fail(
      "sender_domain_not_allowed",
      "Free mailbox addresses cannot send. Use an address on your own verified domain.",
      "from",
    );
  }
  // The field to name in an error about the sender.
  const senderField = senderId === undefined ? "from" : "senderId";

  try {
    return await db.transaction(async (tx): Promise<SendTransactionalResult> => {
      if (idempotencyKey !== undefined) {
        const existing = await findByKey(tx, accountId, idempotencyKey);
        if (existing) {
          return {
            ok: true,
            messageId: existing.id,
            contactId: existing.contactId,
            duplicate: true,
          };
        }
      }

      // Who it comes from: a sender identity gives the address, the name and the domain.
      // Another account's identity or domain looks the same as one that does not exist.
      let fromAddress: string;
      let fromName: string | null = null;
      let domain: { id: string; status: "pending" | "verified" | "failed" | "removed" } | undefined;
      if (senderId !== undefined) {
        const [identity] = await tx
          .select({
            fromEmail: senderIdentities.fromEmail,
            fromName: senderIdentities.fromName,
            domainId: senderIdentities.domainId,
          })
          .from(senderIdentities)
          .where(and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, senderId)));
        if (!identity) {
          return fail(
            "sender_not_found",
            "This sender is not set up in this account. Add the sender first.",
            "senderId",
          );
        }
        // The free-mailbox list can change after an identity was saved, so check it again.
        if (!checkSenderDomain(domainOf(identity.fromEmail), config).ok) {
          return fail(
            "sender_domain_not_allowed",
            "Free mailbox addresses cannot send. Use a sender on your own verified domain.",
            "senderId",
          );
        }
        fromAddress = identity.fromEmail;
        fromName = identity.fromName;
        [domain] = await tx
          .select({ id: domains.id, status: domains.status })
          .from(domains)
          .where(and(eq(domains.accountId, accountId), eq(domains.id, identity.domainId)));
      } else {
        if (from === null) throw new Error("The from address is missing.");
        fromAddress = from;
        [domain] = await tx
          .select({ id: domains.id, status: domains.status })
          .from(domains)
          .where(and(eq(domains.accountId, accountId), eq(domains.name, domainOf(from))));
      }
      if (!domain) {
        return fail(
          "sender_domain_not_found",
          "The sending domain is not set up in this account. Add and verify it first.",
          senderField,
        );
      }
      if (domain.status !== "verified") {
        return fail(
          "sender_domain_not_verified",
          "The sending domain is not verified yet. Finish the domain setup and try again.",
          senderField,
        );
      }

      const [suppressed] = await tx
        .select({ id: suppressions.id })
        .from(suppressions)
        .where(
          and(
            eq(suppressions.accountId, accountId),
            eq(suppressions.email, to),
            // An unsubscribe blocks marketing only, so it never stops transactional mail (D-016).
            eq(suppressions.scope, "all"),
          ),
        );
      if (suppressed) {
        return fail(
          "recipient_suppressed",
          "The recipient is on the suppression list, so we cannot send to this address.",
          "to",
        );
      }

      // Only this stream's own pause can stop it. A marketing pause never does.
      const [paused] = await tx
        .select({ id: streamPauses.id })
        .from(streamPauses)
        .where(
          and(
            eq(streamPauses.accountId, accountId),
            eq(streamPauses.stream, "transactional"),
            isNull(streamPauses.liftedAt),
          ),
        );
      if (paused) {
        return fail(
          "stream_paused",
          "Transactional sending is paused for this account. Check your email for the reason, or contact support.",
        );
      }

      // A transactional send creates the contact as never subscribed. Two sends at once make one.
      await tx.insert(contacts).values({ accountId, email: to }).onConflictDoNothing();
      const [contact] = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.accountId, accountId), eq(contacts.email, to)));
      if (!contact) throw new Error("Contact was not saved.");

      const [message] = await tx
        .insert(messages)
        .values({
          accountId,
          domainId: domain.id,
          contactId: contact.id,
          stream: "transactional",
          fromAddress,
          fromName,
          replyTo,
          tags,
          subject,
          ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        })
        .returning({ id: messages.id });
      if (!message) throw new Error("Message was not saved.");

      // The log names the message by ID. It never holds an address.
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id ?? null,
        action: "message.queued",
        targetType: "message",
        targetId: message.id,
      });

      // Last step before the commit. A failure here rolls back everything above.
      await deps.bodies.put(
        { accountId, messageId: message.id },
        { text: input.text, html: input.html },
      );

      return { ok: true, messageId: message.id, contactId: contact.id, duplicate: false };
    });
  } catch (error) {
    // Two sends with the same key at once: one wins, the other gets the same answer.
    if (idempotencyKey !== undefined && uniqueViolation(error) === IDEMPOTENCY_CONSTRAINT) {
      const existing = await findByKey(db, accountId, idempotencyKey);
      if (existing) {
        return { ok: true, messageId: existing.id, contactId: existing.contactId, duplicate: true };
      }
    }
    throw error;
  }
}
