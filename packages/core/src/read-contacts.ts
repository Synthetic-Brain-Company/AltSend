import { and, contacts, type Db, desc, eq, gte, listMembers, lt, type SQL, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import { loadSegment, segmentNotFound } from "./load-segment.js";
import { ruleCondition } from "./segment-rule.js";
import type { ServiceError } from "./send-transactional.js";

const CONTACT_ID = /^ctc_[0-9A-Za-z]{24}$/;

// What a customer may see about one contact (D-059). A contact is an address and where it stands
// with marketing mail. It holds no body and no event.
export type ContactRead = {
  id: string;
  // The address as we store it: trimmed and in lower case.
  email: string;
  subscriptionStatus: "never_subscribed" | "subscribed" | "unsubscribed";
  // The details of the person (D-124). `null` when not set. They are personal data.
  firstName: string | null;
  lastName: string | null;
  // Fields that the customer names, such as `plan`. An empty object when there are none.
  attributes: Record<string, string>;
  createdAt: Date;
};

export type ListContactsInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  subscriptionStatus?: ContactRead["subscriptionStatus"];
  // Only contacts that are on this list (D-112). A list of another account, and one that does not
  // exist, match nothing. A contact is on a list only through a row in the account's own lists.
  listId?: string;
  // Only contacts that meet the rule of this segment (D-126). A segment of another account, and
  // one that does not exist, give `segment_not_found`.
  segmentId?: string;
  // True: only contacts whose address is blocked for all mail (a bounce, a complaint or a manual
  // block). False: only contacts that are not. An unsubscribe blocks marketing only, so it does
  // not count here: use `subscriptionStatus` for it (D-112).
  blocked?: boolean;
  // Only contacts made at or after this time.
  since?: Date;
  // Only contacts made before this time.
  until?: Date;
};

export type ListContactsResult =
  | { ok: true; contacts: ContactRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

export type GetContactResult =
  { ok: true; contact: ContactRead } | { ok: false; error: ServiceError };

const missingScope = (): { ok: false; error: ServiceError } => ({
  ok: false,
  error: {
    code: "missing_scope",
    message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
  },
});

// Lists the contacts of the caller's account, newest first, one page at a time (D-059). It checks
// the `contacts:read` scope, and the account comes from the caller. Reading is not written to the
// activity log. The log holds changes, and no row changes here.
export async function listContactsAs(
  db: Db,
  caller: KeyCaller,
  input: ListContactsInput,
): Promise<ListContactsResult> {
  if (!caller.scopes.includes("contacts:read")) return missingScope();
  const request = readPage(input, CONTACT_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  let inSegment: SQL | undefined;
  if (input.segmentId !== undefined) {
    const segment = await loadSegment(db, caller.accountId, input.segmentId);
    if (!segment) return segmentNotFound("segmentId");
    inSegment = ruleCondition(segment.rule);
  }

  const rows = await db
    .select({
      id: contacts.id,
      email: contacts.email,
      subscriptionStatus: contacts.subscriptionStatus,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      attributes: contacts.attributes,
      createdAt: contacts.createdAt,
      createdAtText: timeText(contacts.createdAt),
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.accountId, caller.accountId),
        input.subscriptionStatus === undefined
          ? undefined
          : eq(contacts.subscriptionStatus, input.subscriptionStatus),
        input.listId === undefined
          ? undefined
          : sql`exists (
              select 1 from ${listMembers} lm
              where lm.account_id = ${contacts.accountId}
                and lm.contact_id = ${contacts.id}
                and lm.list_id = ${input.listId}
            )`,
        inSegment,
        input.blocked === undefined
          ? undefined
          : input.blocked
            ? sql`exists (
              select 1 from suppressions s
              where s.account_id = ${contacts.accountId}
                and s.email = ${contacts.email}
                and s.scope = 'all'
            )`
            : sql`not exists (
              select 1 from suppressions s
              where s.account_id = ${contacts.accountId}
                and s.email = ${contacts.email}
                and s.scope = 'all'
            )`,
        input.since === undefined ? undefined : gte(contacts.createdAt, input.since),
        input.until === undefined ? undefined : lt(contacts.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${contacts.createdAt}, ${contacts.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two contacts made in the same microsecond. It is never
    // used as an order by itself.
    .orderBy(desc(contacts.createdAt), desc(contacts.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    contacts: page.map(({ createdAtText: _time, ...contact }) => contact),
    nextCursor,
  };
}

// Reads one contact of the caller's account by its ID (D-059). A contact of another account gets
// the same answer as a contact that does not exist: `contact_not_found`. There is no read by
// address, because an address in a URL would reach the logs of every proxy on the way.
export async function getContactAs(
  db: Db,
  caller: KeyCaller,
  input: { contactId: string },
): Promise<GetContactResult> {
  if (!caller.scopes.includes("contacts:read")) return missingScope();
  const [row] = await db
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
    .where(and(eq(contacts.accountId, caller.accountId), eq(contacts.id, input.contactId)));
  if (!row) {
    return {
      ok: false,
      error: {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }
  return { ok: true, contact: row };
}
