import { activityLogEntries, and, asc, type Db, domains, eq, gte, sql } from "@altsend/db";
import type { DomainIdentityClient } from "./domain-setup.js";

// The background check of pending domains (D-122). A customer adds the DNS records and then has to
// call `POST /v1/domains/{id}/verify` to learn that SES saw them. This job asks SES for every
// domain that is still `pending`, so a domain becomes `verified` (or `failed`) without a call.
//
// - It checks only a `pending` domain that is not older than `maxAgeMs`. A domain that never
//   passes is left alone after that time, and the owner can still call verify by hand.
// - It never touches a `verified`, `failed` or `removed` domain. The update changes a row only
//   while it is still `pending`, so a removal or a manual check at the same moment is never
//   undone, and two jobs at once change a domain once.
// - It never creates or removes anything in SES. It uses only `get`.
// - It writes one log entry for each domain that changed, by the system, with the domain ID. It
//   never logs a domain name, a token or a record.
// - SES not working (`unavailable`) stops the run, so one outage does not mean one call for each
//   domain. The next run starts again. A domain that SES does not know is `failed`, as in verify.

export type RecheckDomainsInput = {
  now: Date;
  // A domain older than this is not checked any more.
  maxAgeMs: number;
  // At most this many domains in one run. The ones checked longest ago go first.
  batchSize: number;
  // Only the domains of this account. The background job leaves it out and checks every account.
  accountId?: string | undefined;
};

export type RecheckDomainsSummary = {
  // Domains that SES answered for.
  checked: number;
  verified: number;
  failed: number;
  // True when the run stopped early because SES was not working.
  unavailable: boolean;
};

export async function recheckPendingDomains(
  db: Db,
  ses: Pick<DomainIdentityClient, "get">,
  input: RecheckDomainsInput,
): Promise<RecheckDomainsSummary> {
  const summary: RecheckDomainsSummary = { checked: 0, verified: 0, failed: 0, unavailable: false };
  const cutoff = new Date(input.now.getTime() - input.maxAgeMs);
  const rows = await db
    .select({
      id: domains.id,
      accountId: domains.accountId,
      name: domains.name,
      dkimTokens: domains.dkimTokens,
    })
    .from(domains)
    .where(
      and(
        eq(domains.status, "pending"),
        gte(domains.createdAt, cutoff),
        input.accountId === undefined ? undefined : eq(domains.accountId, input.accountId),
      ),
    )
    // A domain that was never checked goes first. Then the one checked longest ago.
    .orderBy(sql`${domains.checkedAt} asc nulls first`, asc(domains.createdAt), asc(domains.id))
    .limit(input.batchSize);

  for (const row of rows) {
    const seen = await ses.get(row.name);
    let state: "verified" | "pending" | "failed" = "failed";
    let dkimTokens = row.dkimTokens ?? [];
    if (seen.ok) {
      state = seen.identity.state;
      dkimTokens = seen.identity.dkimTokens;
    } else if (seen.reason !== "not_found") {
      summary.unavailable = true;
      break;
    }
    summary.checked += 1;

    const [saved] = await db
      .update(domains)
      .set({ status: state, dkimTokens, checkedAt: input.now })
      .where(
        and(
          eq(domains.accountId, row.accountId),
          eq(domains.id, row.id),
          eq(domains.status, "pending"),
        ),
      )
      .returning({ id: domains.id });
    if (!saved || state === "pending") continue;
    await db.insert(activityLogEntries).values({
      accountId: row.accountId,
      actorType: "system",
      actorId: null,
      action: `domain.${state}`,
      targetType: "domain",
      targetId: row.id,
    });
    summary[state] += 1;
  }
  return summary;
}
