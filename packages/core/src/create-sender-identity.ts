import { activityLogEntries, and, type Db, domains, eq, senderIdentities } from "@altsend/db";
import { checkSenderDomain } from "@altsend/safeguards";
import { domainOf, normalizeEmail } from "./email.js";
import { loadSenderDomainConfig } from "./load-sender-domain-config.js";
import type { Actor, ServiceError } from "./send-transactional.js";

export const MAX_FROM_NAME_LENGTH = 100;
// A control character (line break, tab, and so on), a character that changes the text direction
// (U+202A to U+202E and U+2066 to U+2069: they can make a name read backwards and hide its end),
// or a character that lets a name pose as an address in an inbox:
// "Support <help@bank.example>" or "help@bank.example".
// Arabic and Hebrew letters are fine. So are the plain left and right marks (U+200E, U+200F).
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
export const REFUSED_IN_NAME = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>@]/;

export type CreateSenderIdentityInput = {
  accountId: string;
  actor: Actor;
  domainId: string;
  fromEmail: string;
  fromName: string;
};

export type CreateSenderIdentityResult =
  | { ok: true; senderId: string; fromEmail: string; fromName: string }
  | { ok: false; error: ServiceError };

function fail(
  code: ServiceError["code"],
  message: string,
  field: string,
): CreateSenderIdentityResult {
  return { ok: false, error: { code, message, field } };
}

// Saves who an email comes from: a from email on one of the account's own domains, and a from
// name. It does not need the domain to be verified yet, so a customer can set up while DNS
// waits. Sending still needs a verified domain.
// The activity log names rows by ID and never holds an address or a name.
//
// Who may call this is checked by `sender-control.ts`.
//
// Not done here yet: changing or removing an identity, and sending with one
// (`sendTransactional` still takes a plain `from` address).
export async function createSenderIdentity(
  db: Db,
  input: CreateSenderIdentityInput,
): Promise<CreateSenderIdentityResult> {
  const { accountId, actor, domainId } = input;

  const fromEmail = normalizeEmail(input.fromEmail);
  if (fromEmail === null) {
    return fail(
      "invalid_email",
      "The from email is not a valid address. Fix it and try again.",
      "fromEmail",
    );
  }

  const fromName = input.fromName.trim();
  if (fromName.length === 0 || fromName.length > MAX_FROM_NAME_LENGTH) {
    return fail(
      "invalid_from_name",
      `The from name must be 1 to ${MAX_FROM_NAME_LENGTH} characters. Change it and try again.`,
      "fromName",
    );
  }
  if (REFUSED_IN_NAME.test(fromName)) {
    return fail(
      "invalid_from_name",
      "The from name cannot have line breaks, control characters, characters that change the text direction, @, < or >. Remove them and try again.",
      "fromName",
    );
  }

  // Another account's domain looks the same as a domain that does not exist.
  const [domain] = await db
    .select({ id: domains.id, name: domains.name })
    .from(domains)
    .where(and(eq(domains.accountId, accountId), eq(domains.id, domainId)));
  if (!domain) {
    return fail(
      "sender_domain_not_found",
      "This domain is not set up for your account. Add the domain first.",
      "domainId",
    );
  }

  // The free-mailbox list comes from the database each time, so no caller can pass a wrong one
  // (D-028). An empty list throws: that is a setup mistake and it must not let a free mailbox pass.
  const config = await loadSenderDomainConfig(db);
  const allowed = checkSenderDomain(domain.name, config);
  if (!allowed.ok) {
    return fail(
      allowed.code,
      "This domain is a free mailbox, so it cannot send. Use a domain you own.",
      "domainId",
    );
  }

  if (domainOf(fromEmail) !== domain.name) {
    return fail(
      "sender_not_on_domain",
      "The from email must be on the domain you chose. Use an address on that domain.",
      "fromEmail",
    );
  }

  return db.transaction(async (tx): Promise<CreateSenderIdentityResult> => {
    const [created] = await tx
      .insert(senderIdentities)
      .values({ accountId, domainId: domain.id, fromEmail, fromName })
      .onConflictDoNothing()
      .returning({ id: senderIdentities.id });
    if (!created) {
      return fail(
        "sender_exists",
        "This from email is already set up. Use it, or choose a different address.",
        "fromEmail",
      );
    }
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: actor.type,
      actorId: actor.id ?? null,
      action: "sender.created",
      targetType: "sender_identity",
      targetId: created.id,
    });
    return { ok: true, senderId: created.id, fromEmail, fromName };
  });
}
