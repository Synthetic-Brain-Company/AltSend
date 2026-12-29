import { and, consents, contacts, type Db, desc, eq, gte, lt, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { ServiceError } from "./send-transactional.js";

const CONSENT_ID = /^cns_[0-9A-Za-z]{24}$/;

// What a customer may see about one consent record (D-068): when a person agreed to marketing mail,
// and how we learned of it. A record is never changed or removed, so the list is the proof.
export type ConsentRead = {
  id: string;
  source: "api" | "form" | "import" | "dashboard";
  // Short text about how the person agreed, as the customer wrote it. It is null when there is none.
  note: string | null;
  createdAt: Date;
};

export type ListConsentsInput = {
  // The contact whose consent records to list. It must belong to the caller's account.
  contactId: string;
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  // Only records with this source (D-094).
  source?: ConsentRead["source"];
  // Only records made at or after this time.
  since?: Date;
  // Only records made before this time.
  until?: Date;
};

export type ListConsentsResult =
  | { ok: true; consents: ConsentRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

// Lists the consent records of one contact of the caller's account, newest first, one page at a
// time (D-068). It checks the `contacts:read` scope, and the account comes from the caller. A
// contact of another account gets the same answer as a contact that does not exist:
// `contact_not_found`. Reading is not written to the activity log (D-054).
export async function listConsentsAs(
  db: Db,
  caller: KeyCaller,
  input: ListConsentsInput,
): Promise<ListConsentsResult> {
  if (!caller.scopes.includes("contacts:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
      },
    };
  }
  const request = readPage(input, CONSENT_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const [contact] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.accountId, caller.accountId), eq(contacts.id, input.contactId)));
  if (!contact) {
    return {
      ok: false,
      error: {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }

  const rows = await db
    .select({
      id: consents.id,
      source: consents.source,
      note: consents.note,
      createdAt: consents.createdAt,
      createdAtText: timeText(consents.createdAt),
    })
    .from(consents)
    .where(
      and(
        eq(consents.accountId, caller.accountId),
        eq(consents.contactId, contact.id),
        input.source === undefined ? undefined : eq(consents.source, input.source),
        input.since === undefined ? undefined : gte(consents.createdAt, input.since),
        input.until === undefined ? undefined : lt(consents.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${consents.createdAt}, ${consents.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two records made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(consents.createdAt), desc(consents.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    consents: page.map(({ createdAtText: _time, ...consent }) => consent),
    nextCursor,
  };
}
