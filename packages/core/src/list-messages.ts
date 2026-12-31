import { and, contacts, type Db, desc, eq, gte, lt, messages, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { MessageView } from "./get-message.js";
import type { ServiceError } from "./send-transactional.js";

export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "./cursor.js";

const MESSAGE_ID = /^msg_[0-9A-Za-z]{24}$/;

// One email in a list: the same as one email read alone (D-054), without its events. To see the
// events, read the email.
export type MessageListItem = Omit<MessageView, "events">;

export type ListMessagesInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  status?: MessageView["status"];
  stream?: MessageView["stream"];
  // Only the emails that failed with this code, exactly (D-096).
  failureCode?: string;
  // Only the emails to this contact (D-078). A contact of another account matches nothing.
  contactId?: string;
  // Only the emails sent from this domain (D-085). A domain of another account matches nothing.
  domainId?: string;
  // Only the emails of this broadcast (D-110). A broadcast of another account matches nothing.
  broadcastId?: string;
  // Only the emails with this tag (D-134). Exact, and case matters.
  tag?: string;
  // Only emails made at or after this time (D-077).
  since?: Date;
  // Only emails made before this time (D-077).
  until?: Date;
};

export type ListMessagesResult =
  | { ok: true; messages: MessageListItem[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

// Lists the emails of the caller's account, newest first (D-058). It checks the `emails:read`
// scope, and the account comes from the caller. A cursor holds only a time and an ID, so one
// account cannot use it to see another account's emails: every query is scoped by account.
// Reading is not written to the activity log (D-054).
export async function listMessagesAs(
  db: Db,
  caller: KeyCaller,
  input: ListMessagesInput,
): Promise<ListMessagesResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }

  const request = readPage(input, MESSAGE_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const { accountId } = caller;
  const rows = await db
    .select({
      id: messages.id,
      stream: messages.stream,
      status: messages.status,
      from: messages.fromAddress,
      fromName: messages.fromName,
      replyTo: messages.replyTo,
      tags: messages.tags,
      to: contacts.email,
      subject: messages.subject,
      createdAt: messages.createdAt,
      sentAt: messages.sentAt,
      failureCode: messages.failureCode,
      broadcastId: messages.broadcastId,
      createdAtText: timeText(messages.createdAt),
    })
    .from(messages)
    .innerJoin(
      contacts,
      and(eq(contacts.accountId, messages.accountId), eq(contacts.id, messages.contactId)),
    )
    .where(
      and(
        eq(messages.accountId, accountId),
        input.status === undefined ? undefined : eq(messages.status, input.status),
        input.stream === undefined ? undefined : eq(messages.stream, input.stream),
        input.failureCode === undefined ? undefined : eq(messages.failureCode, input.failureCode),
        input.contactId === undefined ? undefined : eq(messages.contactId, input.contactId),
        input.domainId === undefined ? undefined : eq(messages.domainId, input.domainId),
        input.broadcastId === undefined ? undefined : eq(messages.broadcastId, input.broadcastId),
        input.tag === undefined ? undefined : sql`${input.tag} = any(${messages.tags})`,
        input.since === undefined ? undefined : gte(messages.createdAt, input.since),
        input.until === undefined ? undefined : lt(messages.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${messages.createdAt}, ${messages.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two emails made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(messages.createdAt), desc(messages.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    messages: page.map(({ createdAtText: _time, ...item }) => item),
    nextCursor,
  };
}
