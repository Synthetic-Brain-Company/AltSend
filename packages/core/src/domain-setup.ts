import { activityLogEntries, and, type Db, domains, eq, ne, sql } from "@altsend/db";
import { checkSenderDomain } from "@altsend/safeguards";
import { actorOf, asPerson, type KeyCaller, mayAskApproval } from "./api-keys.js";
import { openApproval, useApproval } from "./approvals.js";
import { checkWriteLimit } from "./key-control.js";
import { loadSenderDomainConfig } from "./load-sender-domain-config.js";
import type { DomainRead } from "./read-domains.js";
import type { ServiceError } from "./send-transactional.js";

// Sending domain setup (D-099): add a domain, check its DNS, take it away. The owner of a domain
// proves control with three DNS records (DKIM). Only a verified domain can send, and a removed
// domain never sends again.
//
// SES is the one place that knows if the records are in place, and the one place that holds the
// identity of a domain. This file talks to SES only through `DomainIdentityClient`, so a test
// never calls SES and core never knows how SES is called.

export type DomainIdentityState = {
  // `verified`: SES checked the records and lets the domain send. `failed`: SES gave up. `pending`:
  // SES is still checking, or has not started.
  state: "verified" | "pending" | "failed";
  dkimTokens: string[];
};

// Why SES could not do it. `exists`: SES already has the domain. `not_found`: SES has no such
// domain. `unavailable`: SES or our setup for SES is not working now. Nothing here holds a key.
export type DomainIdentityFailure = "exists" | "not_found" | "unavailable";

export type DomainIdentityClient = {
  create(
    domain: string,
  ): Promise<
    { ok: true; identity: DomainIdentityState } | { ok: false; reason: DomainIdentityFailure }
  >;
  get(
    domain: string,
  ): Promise<
    { ok: true; identity: DomainIdentityState } | { ok: false; reason: DomainIdentityFailure }
  >;
  remove(domain: string): Promise<{ ok: true } | { ok: false; reason: DomainIdentityFailure }>;
};

// One DNS record that the owner of the domain adds. SES checks them by itself.
export type DnsRecord = { type: "CNAME"; name: string; value: string };

// The three records for the DKIM tokens of a domain.
export function dkimRecords(domain: string, tokens: readonly string[]): DnsRecord[] {
  return tokens.map((token) => ({
    type: "CNAME",
    name: `${token}._domainkey.${domain}`,
    value: `${token}.dkim.amazonses.com`,
  }));
}

const DOMAIN_ID = /^dom_[0-9A-Za-z]{24}$/;
// Lower case labels of letters, digits and hyphens, two or more of them, at most 253 characters.
const DOMAIN_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const WRITE_SCOPE_MESSAGE =
  "This API key cannot change domains. Use a key with the domains:write scope.";
const READ_SCOPE_MESSAGE =
  "This API key cannot read domains. Use a key with the domains:read scope.";
const UNAVAILABLE_MESSAGE = "Domain setup is not available right now. Try again later.";

function fail(code: ServiceError["code"], message: string, field?: string) {
  return {
    ok: false as const,
    error: field === undefined ? { code, message } : { code, message, field },
  };
}

const notFound = () =>
  fail("domain_not_found", "No domain with this ID. Check the ID and try again.", "id");

// A failure inside a transaction that must roll the whole transaction back.
class Rollback extends Error {
  constructor(readonly error: ServiceError) {
    super(error.code);
  }
}

const readColumns = {
  id: domains.id,
  name: domains.name,
  status: domains.status,
  createdAt: domains.createdAt,
};

export type DomainSetupSuccess = {
  ok: true;
  domain: DomainRead;
  // The records the owner adds in DNS. Empty for a removed domain.
  dnsRecords: DnsRecord[];
};

export type AddDomainInput = { name: string };
export type AddDomainResult =
  // `created` is false when the account already had this domain. Nothing changed then.
  | { ok: true; created: boolean; domain: DomainRead; dnsRecords: DnsRecord[] }
  | { ok: false; error: ServiceError };

// Adds a sending domain to the caller's account (D-099). The domain starts as `pending`. It can
// send only after its DNS records are in place and `verifyDomainAs` has seen SES accept them, so
// adding sends nothing and needs no approval. Adding the same name again gives the domain that is
// already there. A free-mailbox domain is refused, and so is a domain that another account uses.
//
// Two accounts adding the same name at once cannot both win: the check and the insert run under
// one lock for that name. SES holds one identity per domain, so SES is the second lock.
export async function addDomainAs(
  db: Db,
  caller: KeyCaller,
  input: AddDomainInput,
  ses: DomainIdentityClient,
): Promise<AddDomainResult> {
  if (!caller.scopes.includes("domains:write")) return fail("missing_scope", WRITE_SCOPE_MESSAGE);
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  const name = input.name.trim().toLowerCase();
  if (!DOMAIN_NAME.test(name)) {
    return fail(
      "invalid_domain",
      "Give a domain name such as mail.example.com: letters, digits and hyphens, with a dot.",
      "name",
    );
  }
  if (!checkSenderDomain(name, await loadSenderDomainConfig(db)).ok) {
    return fail(
      "invalid_domain",
      "A free mailbox domain cannot be a sending domain. Use a domain that you own.",
      "name",
    );
  }
  const { accountId } = caller;

  try {
    return await db.transaction(async (tx): Promise<AddDomainResult> => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`domain:${name}`}))`);
      const [own] = await tx
        .select({ ...readColumns, dkimTokens: domains.dkimTokens })
        .from(domains)
        .where(and(eq(domains.accountId, accountId), eq(domains.name, name)));
      if (own && own.status !== "removed") {
        const { dkimTokens, ...domain } = own;
        return {
          ok: true,
          created: false,
          domain,
          dnsRecords: dkimRecords(name, dkimTokens ?? []),
        };
      }
      const [other] = await tx
        .select({ id: domains.id })
        .from(domains)
        .where(
          and(
            eq(domains.name, name),
            ne(domains.accountId, accountId),
            ne(domains.status, "removed"),
          ),
        )
        .limit(1);
      if (other) {
        return fail(
          "domain_taken",
          "Another account already uses this domain. If it is yours, contact support.",
          "name",
        );
      }

      // No account uses the domain. If SES still has an identity for it, that is a leftover of an
      // earlier try, and we take it over.
      let made = await ses.create(name);
      if (!made.ok && made.reason === "exists") made = await ses.get(name);
      if (!made.ok) return fail("domain_service_unavailable", UNAVAILABLE_MESSAGE);
      const { dkimTokens } = made.identity;

      let row: DomainRead | undefined;
      if (own) {
        [row] = await tx
          .update(domains)
          .set({ status: "pending", dkimTokens, checkedAt: null })
          .where(and(eq(domains.accountId, accountId), eq(domains.id, own.id)))
          .returning(readColumns);
      } else {
        [row] = await tx
          .insert(domains)
          .values({ accountId, name, status: "pending", dkimTokens })
          .returning(readColumns);
      }
      if (!row) throw new Error("The domain was not saved.");
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "domain.added",
        targetType: "domain",
        targetId: row.id,
      });
      return { ok: true, created: true, domain: row, dnsRecords: dkimRecords(name, dkimTokens) };
    });
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }
}

export type VerifyDomainResult =
  // `changed` is false when SES says the same as before.
  | { ok: true; changed: boolean; domain: DomainRead; dnsRecords: DnsRecord[] }
  | { ok: false; error: ServiceError };

// Asks SES where the DNS check of one domain stands, and saves the answer (D-099). The domain
// becomes `verified` when SES lets it send, `failed` when SES gave up, and `pending` while SES is
// still checking. A verified domain that SES no longer accepts goes back to `pending`, so it stops
// sending at once. Safe to call again and again. Each change is in the activity log.
export async function verifyDomainAs(
  db: Db,
  caller: KeyCaller,
  input: { domainId: string },
  ses: DomainIdentityClient,
): Promise<VerifyDomainResult> {
  if (!caller.scopes.includes("domains:write")) return fail("missing_scope", WRITE_SCOPE_MESSAGE);
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!DOMAIN_ID.test(input.domainId)) return notFound();
  const { accountId } = caller;
  const [row] = await db
    .select({ ...readColumns, dkimTokens: domains.dkimTokens })
    .from(domains)
    .where(and(eq(domains.accountId, accountId), eq(domains.id, input.domainId)));
  if (!row || row.status === "removed") return notFound();

  const seen = await ses.get(row.name);
  let state: DomainIdentityState["state"] = "failed";
  let dkimTokens = row.dkimTokens ?? [];
  if (seen.ok) {
    state = seen.identity.state;
    dkimTokens = seen.identity.dkimTokens;
  } else if (seen.reason !== "not_found") {
    return fail("domain_service_unavailable", UNAVAILABLE_MESSAGE);
  }

  // One statement changes the row only while the domain is not removed, so a removal that runs at
  // the same time is never undone.
  const changed = state !== row.status;
  const [saved] = await db
    .update(domains)
    .set({ status: state, dkimTokens, checkedAt: new Date() })
    .where(
      and(eq(domains.accountId, accountId), eq(domains.id, row.id), ne(domains.status, "removed")),
    )
    .returning(readColumns);
  if (!saved) return notFound();
  if (changed) {
    await db.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: `domain.${state}`,
      targetType: "domain",
      targetId: row.id,
    });
  }
  return { ok: true, changed, domain: saved, dnsRecords: dkimRecords(saved.name, dkimTokens) };
}

export type GetDomainRecordsResult =
  { ok: true; domain: DomainRead; dnsRecords: DnsRecord[] } | { ok: false; error: ServiceError };

// Gives the DNS records that the owner of a domain adds (D-099). The same records as `addDomainAs`
// gave, for an owner who comes back later. A removed domain has none.
export async function getDomainRecordsAs(
  db: Db,
  caller: KeyCaller,
  input: { domainId: string },
): Promise<GetDomainRecordsResult> {
  if (!caller.scopes.includes("domains:read")) return fail("missing_scope", READ_SCOPE_MESSAGE);
  if (!DOMAIN_ID.test(input.domainId)) return notFound();
  const [row] = await db
    .select({ ...readColumns, dkimTokens: domains.dkimTokens })
    .from(domains)
    .where(and(eq(domains.accountId, caller.accountId), eq(domains.id, input.domainId)));
  if (!row) return notFound();
  const { dkimTokens, ...domain } = row;
  return {
    ok: true,
    domain,
    dnsRecords: row.status === "removed" ? [] : dkimRecords(row.name, dkimTokens ?? []),
  };
}

export type RemoveDomainResult =
  // `removed`: the domain is removed now (or was already). `approval_pending`: a person has to
  // approve first. Ask again after the approval. `approvalId` names the request.
  | { ok: true; outcome: "removed"; changed: boolean; domain: DomainRead }
  | { ok: true; outcome: "approval_pending"; approvalId: string; domain: DomainRead }
  | { ok: false; error: ServiceError };

// Removes a sending domain (D-099). Changing a sending domain goes through the approval gate
// (CLAUDE.md, rule 2, D-098). The first call saves a request for a person to approve and removes
// nothing. After an owner or an admin approved it, the same call removes the domain, once. The
// domain then never sends again, and its identity in SES is deleted. If SES cannot delete it, the
// whole removal is rolled back, the approval stays good, and the call can be repeated.
export async function removeDomainAs(
  db: Db,
  caller: KeyCaller,
  input: { domainId: string },
  ses: DomainIdentityClient,
): Promise<RemoveDomainResult> {
  if (!caller.scopes.includes("domains:write")) return fail("missing_scope", WRITE_SCOPE_MESSAGE);
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!DOMAIN_ID.test(input.domainId)) return notFound();
  const { accountId } = caller;
  const [row] = await db
    .select(readColumns)
    .from(domains)
    .where(and(eq(domains.accountId, accountId), eq(domains.id, input.domainId)));
  if (!row) return notFound();
  if (row.status === "removed") {
    return { ok: true, outcome: "removed", changed: false, domain: row };
  }
  const actor = actorOf(caller);

  try {
    const outcome = await db.transaction(async (tx) => {
      const used = await useApproval(tx, {
        accountId,
        actor,
        kind: "domain_change",
        subjectType: "domain",
        subjectId: row.id,
      });
      if (!used.ok) return "approval_required" as const;
      const [saved] = await tx
        .update(domains)
        .set({ status: "removed" })
        .where(
          and(
            eq(domains.accountId, accountId),
            eq(domains.id, row.id),
            ne(domains.status, "removed"),
          ),
        )
        .returning(readColumns);
      if (!saved)
        throw new Rollback({
          code: "domain_not_found",
          message: "No domain with this ID. Check the ID and try again.",
          field: "id",
        });
      const gone = await ses.remove(row.name);
      if (!gone.ok)
        throw new Rollback({ code: "domain_service_unavailable", message: UNAVAILABLE_MESSAGE });
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "domain.removed",
        targetType: "domain",
        targetId: row.id,
      });
      return saved;
    });
    if (outcome !== "approval_required") {
      return { ok: true, outcome: "removed", changed: true, domain: outcome };
    }
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }

  // A call that ran at the same moment may have removed the domain with the approval just now. Then
  // there is nothing to ask for.
  const [now] = await db
    .select(readColumns)
    .from(domains)
    .where(and(eq(domains.accountId, accountId), eq(domains.id, row.id)));
  if (now?.status === "removed") {
    return { ok: true, outcome: "removed", changed: false, domain: now };
  }

  // A key in the mode `blocked` never asks a person (D-100). The action is refused.
  if (!mayAskApproval(caller)) {
    return fail(
      "approval_required",
      "This action needs a person to approve it, and this API key cannot ask for approval. Ask a person to do it, or use a key that can ask.",
    );
  }

  const asked = await openApproval(db, {
    accountId,
    actor,
    kind: "domain_change",
    subjectType: "domain",
    subjectId: row.id,
    summary: `Remove the sending domain ${row.name}. It will never send mail again.`,
  });
  if (!asked.ok) return asked;
  return { ok: true, outcome: "approval_pending", approvalId: asked.approvalId, domain: row };
}
