import { and, type Db, desc, domains, eq, gte, lt, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { ServiceError } from "./send-transactional.js";

const DOMAIN_ID = /^dom_[0-9A-Za-z]{24}$/;

// What a customer may see about one sending domain (D-061): its name, and whether it may send.
// Only a verified domain can send. A domain that is `pending` waits for its DNS records to be
// checked, and one that is `failed` was checked and did not pass.
export type DomainRead = {
  id: string;
  // The domain as we store it, in lower case.
  name: string;
  status: "pending" | "verified" | "failed" | "removed";
  createdAt: Date;
};

export type ListDomainsInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  status?: DomainRead["status"];
  // Only domains added at or after this time.
  since?: Date;
  // Only domains added before this time.
  until?: Date;
};

export type ListDomainsResult =
  | { ok: true; domains: DomainRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

export type GetDomainResult = { ok: true; domain: DomainRead } | { ok: false; error: ServiceError };

const missingScope = (): { ok: false; error: ServiceError } => ({
  ok: false,
  error: {
    code: "missing_scope",
    message: "This API key cannot read domains. Use a key with the domains:read scope.",
  },
});

// Lists the sending domains of the caller's account, newest first, one page at a time (D-061). It
// checks the `domains:read` scope, and the account comes from the caller. Reading is not written
// to the activity log. The log holds changes, and no row changes here.
export async function listDomainsAs(
  db: Db,
  caller: KeyCaller,
  input: ListDomainsInput,
): Promise<ListDomainsResult> {
  if (!caller.scopes.includes("domains:read")) return missingScope();
  const request = readPage(input, DOMAIN_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({
      id: domains.id,
      name: domains.name,
      status: domains.status,
      createdAt: domains.createdAt,
      createdAtText: timeText(domains.createdAt),
    })
    .from(domains)
    .where(
      and(
        eq(domains.accountId, caller.accountId),
        input.status === undefined ? undefined : eq(domains.status, input.status),
        input.since === undefined ? undefined : gte(domains.createdAt, input.since),
        input.until === undefined ? undefined : lt(domains.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${domains.createdAt}, ${domains.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two domains made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(domains.createdAt), desc(domains.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    domains: page.map(({ createdAtText: _time, ...domain }) => domain),
    nextCursor,
  };
}

// Reads one sending domain of the caller's account by its ID (D-061). A domain of another account
// gets the same answer as a domain that does not exist: `domain_not_found`.
export async function getDomainAs(
  db: Db,
  caller: KeyCaller,
  input: { domainId: string },
): Promise<GetDomainResult> {
  if (!caller.scopes.includes("domains:read")) return missingScope();
  const [row] = await db
    .select({
      id: domains.id,
      name: domains.name,
      status: domains.status,
      createdAt: domains.createdAt,
    })
    .from(domains)
    .where(and(eq(domains.accountId, caller.accountId), eq(domains.id, input.domainId)));
  if (!row) {
    return {
      ok: false,
      error: {
        code: "domain_not_found",
        message: "No domain with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }
  return { ok: true, domain: row };
}
