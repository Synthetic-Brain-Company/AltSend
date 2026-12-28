import { and, contacts, type Db, desc, eq, messages, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { decodeCursor, encodeCursor, timeText } from "./cursor.js";
import type { MessageView } from "./get-message.js";
import type { ServiceError } from "./send-transactional.js";

// How many emails a page holds when the caller does not say, and the most it may ask for.
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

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

  const limit = input.limit ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    return {
      ok: false,
      error: {
        code: "invalid_limit",
        message: `The limit must be a whole number from 1 to ${MAX_PAGE_SIZE}. Change it and try again.`,
        field: "limit",
      },
    };
  }

  let after: { time: string; id: string } | null = null;
  if (input.cursor !== undefined) {
    after = decodeCursor(input.cursor, MESSAGE_ID);
    if (after === null) {
      return {
        ok: false,
        error: {
          code: "invalid_cursor",
          message:
            "This cursor is not valid. Send the nextCursor from the last page as it is, or leave it out to start again.",
          field: "cursor",
        },
      };
    }
  }

  const { accountId } = caller;
  const rows = await db
    .select({
      id: messages.id,
      stream: messages.stream,
      status: messages.status,
      from: messages.fromAddress,
      fromName: messages.fromName,
      to: contacts.email,
      subject: messages.subject,
      createdAt: messages.createdAt,
      sentAt: messages.sentAt,
      failureCode: messages.failureCode,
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
