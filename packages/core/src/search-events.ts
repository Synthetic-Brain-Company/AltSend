import { and, type Db, desc, emailEvents, eq, gte, inArray, lt, messages, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { ServiceError } from "./send-transactional.js";

const EVENT_ID = /^evt_[0-9A-Za-z]{24}$/;

// What a customer may see about one event (D-060): what SES told us about one email. It holds no
// address and no text from SES. To see the address, read the email (D-054).
export type EventView = {
  id: string;
  // The email this event is about.
  messageId: string;
  type:
    | "delivered"
    | "hard_bounce"
    | "soft_bounce"
    | "complaint"
    | "reject"
    | "delivery_delay"
    | "opened"
    | "clicked";
  // When it happened, as SES says. Not when we saved it. For an open or a click, when we saw it.
  occurredAt: Date;
  // True when an open or a click looks like a program and not a person (D-136). Always false for
  // news from SES. Never count it as real engagement.
  likelyMachine: boolean;
};

export type SearchEventsInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  type?: EventView["type"];
  // Only the events that look like a program (`true`) or only the others (`false`) (D-136).
  likelyMachine?: boolean;
  messageId?: string;
  // Only the events of the emails to this contact (D-079). A contact of another account matches
  // nothing.
  contactId?: string;
  // Only the events of the emails sent from this domain (D-086). A domain of another account
  // matches nothing.
  domainId?: string;
  // Only the events of the emails in this stream (D-092).
  stream?: "transactional" | "marketing";
  // Only the events of the emails of this broadcast (D-110). A broadcast of another account matches
  // nothing.
  broadcastId?: string;
  // Only events at or after this time.
  since?: Date;
  // Only events before this time.
  until?: Date;
};

export type SearchEventsResult =
  { ok: true; events: EventView[]; nextCursor: string | null } | { ok: false; error: ServiceError };

// Searches the email events of the caller's account, newest first, one page at a time (D-060). It
// checks the `emails:read` scope, and the account comes from the caller. A `messageId` of another
// account matches nothing: the query is always scoped to the caller's account, so the answer is
// an empty page, the same as for an email that does not exist. Reading is not written to the
// activity log.
export async function searchEventsAs(
  db: Db,
  caller: KeyCaller,
  input: SearchEventsInput,
): Promise<SearchEventsResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }
  const request = readPage(input, EVENT_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({
      id: emailEvents.id,
      messageId: emailEvents.messageId,
      type: emailEvents.type,
      occurredAt: emailEvents.occurredAt,
      likelyMachine: emailEvents.likelyMachine,
      occurredAtText: timeText(emailEvents.occurredAt),
    })
    .from(emailEvents)
    .where(
      and(
        eq(emailEvents.accountId, caller.accountId),
        input.type === undefined ? undefined : eq(emailEvents.type, input.type),
        input.likelyMachine === undefined
          ? undefined
          : eq(emailEvents.likelyMachine, input.likelyMachine),
        input.messageId === undefined ? undefined : eq(emailEvents.messageId, input.messageId),
        // The emails are looked up in the caller's account only, so a contact of another account
        // finds no email and so no event. The event query is already scoped to the account, and an
        // event and its email are always in the same account, so this check alone changes no answer.
        // It stays as a second lock for tenant isolation.
        input.contactId === undefined
          ? undefined
          : inArray(
              emailEvents.messageId,
              db
                .select({ id: messages.id })
                .from(messages)
                .where(
                  and(
                    eq(messages.accountId, caller.accountId),
                    eq(messages.contactId, input.contactId),
                  ),
                ),
            ),
        // The same for a domain: the emails are looked up in the caller's account only.
        input.domainId === undefined
          ? undefined
          : inArray(
              emailEvents.messageId,
              db
                .select({ id: messages.id })
                .from(messages)
                .where(
                  and(
                    eq(messages.accountId, caller.accountId),
                    eq(messages.domainId, input.domainId),
                  ),
                ),
            ),
        // The same for a stream: the emails are looked up in the caller's account only.
        input.stream === undefined
          ? undefined
          : inArray(
              emailEvents.messageId,
              db
                .select({ id: messages.id })
                .from(messages)
                .where(
                  and(eq(messages.accountId, caller.accountId), eq(messages.stream, input.stream)),
                ),
            ),
        // The same for a broadcast: the emails are looked up in the caller's account only.
        input.broadcastId === undefined
          ? undefined
          : inArray(
              emailEvents.messageId,
              db
                .select({ id: messages.id })
                .from(messages)
                .where(
                  and(
                    eq(messages.accountId, caller.accountId),
                    eq(messages.broadcastId, input.broadcastId),
                  ),
                ),
            ),
        input.since === undefined ? undefined : gte(emailEvents.occurredAt, input.since),
        input.until === undefined ? undefined : lt(emailEvents.occurredAt, input.until),
        after === null
          ? undefined
          : sql`(${emailEvents.occurredAt}, ${emailEvents.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two events at the same microsecond. It is never used as an
    // order by itself.
    .orderBy(desc(emailEvents.occurredAt), desc(emailEvents.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.occurredAtText, last.id) : null;
  return {
    ok: true,
    events: page.map(({ occurredAtText: _time, ...event }) => event),
    nextCursor,
  };
}

export type GetEventResult = { ok: true; event: EventView } | { ok: false; error: ServiceError };

// Reads one email event of the caller's account by its ID (D-074). An event of another account
// gets the same answer as one that does not exist: `event_not_found`. It shows the same fields as
// the search: no address and no text from SES.
export async function getEventAs(
  db: Db,
  caller: KeyCaller,
  input: { eventId: string },
): Promise<GetEventResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }
  const [row] = await db
    .select({
      id: emailEvents.id,
      messageId: emailEvents.messageId,
      type: emailEvents.type,
      occurredAt: emailEvents.occurredAt,
      likelyMachine: emailEvents.likelyMachine,
    })
    .from(emailEvents)
    .where(and(eq(emailEvents.accountId, caller.accountId), eq(emailEvents.id, input.eventId)));
  if (!row) {
    return {
      ok: false,
      error: {
        code: "event_not_found",
        message: "No event with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }
  return { ok: true, event: row };
}
