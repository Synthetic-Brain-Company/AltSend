import {
  activityLogEntries,
  and,
  contacts,
  type Db,
  domains,
  eq,
  isNull,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { checkSenderDomain, type SenderDomainConfig } from "@altsend/safeguards";
import { domainOf, normalizeEmail } from "./email.js";

export type Actor = { type: "person" | "agent" | "key" | "system"; id?: string };

export type SendTransactionalInput = {
  accountId: string;
  actor: Actor;
  from: string;
  to: string;
  subject: string;
  // The same key in the same account is the same send.
  idempotencyKey?: string;
};

// One error shape for every door: { code, message, field }. Codes are stable.
export type ServiceError = {
  code:
    | "invalid_email"
    | "invalid_subject"
    | "invalid_note"
    | "invalid_event"
    | "invalid_from_name"
    | "sender_not_on_domain"
    | "sender_exists"
    | "message_not_found"
    | "stream_paused"
    | "sender_domain_not_allowed"
    | "sender_domain_not_found"
    | "sender_domain_not_verified"
    | "recipient_suppressed";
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
// Only a bad address, a free-mailbox or unverified sender, or a suppressed recipient stops it.
// Plans, contact limits and marketing rules never do.
//
// Not done here yet: who may call this (roles and key scopes arrive with auth), and the queue.
export async function sendTransactional(
  db: Db,
  config: SenderDomainConfig,
  input: SendTransactionalInput,
): Promise<SendTransactionalResult> {
  const from = normalizeEmail(input.from);
  if (from === null) {
    return fail(
      "invalid_email",
      "The from address is not a valid email address. Fix it and try again.",
      "from",
    );
  }
  const to = normalizeEmail(input.to);
  if (to === null) {
    return fail(
      "invalid_email",
      "The to address is not a valid email address. Fix it and try again.",
      "to",
    );
  }
  const subject = input.subject.trim();
  if (subject === "") {
    return fail("invalid_subject", "The subject is empty. Add a subject and try again.", "subject");
  }

  const fromDomain = domainOf(from);
  if (!checkSenderDomain(fromDomain, config).ok) {
    return fail(
      "sender_domain_not_allowed",
      "Free mailbox addresses cannot send. Use an address on your own verified domain.",
      "from",
    );
  }

  const { accountId, actor, idempotencyKey } = input;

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

      // Another account's domain looks the same as a domain that does not exist.
      const [domain] = await tx
        .select({ id: domains.id, status: domains.status })
        .from(domains)
        .where(and(eq(domains.accountId, accountId), eq(domains.name, fromDomain)));
      if (!domain) {
        return fail(
          "sender_domain_not_found",
          "The sending domain is not set up in this account. Add and verify it first.",
          "from",
        );
      }
      if (domain.status !== "verified") {
        return fail(
          "sender_domain_not_verified",
          "The sending domain is not verified yet. Finish the domain setup and try again.",
          "from",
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
          fromAddress: from,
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
