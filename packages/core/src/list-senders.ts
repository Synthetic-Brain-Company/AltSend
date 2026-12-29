import { and, type Db, desc, eq, gte, lt, senderIdentities, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { ServiceError } from "./send-transactional.js";

const SENDER_ID = /^snd_[0-9A-Za-z]{24}$/;

// What a customer may see about one sender identity (D-065): who an email can come from, and which
// domain that address is on.
export type SenderRead = {
  id: string;
  // The domain that the address is on.
  domainId: string;
  // The from address, in lower case.
  fromEmail: string;
  // The name that people see in their inbox.
  fromName: string;
  createdAt: Date;
};

export type ListSendersInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  // Only senders on this domain.
  domainId?: string;
  // Only senders made at or after this time.
  since?: Date;
  // Only senders made before this time.
  until?: Date;
};

export type ListSendersResult =
  | { ok: true; senders: SenderRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

// Lists the sender identities of the caller's account, newest first, one page at a time (D-065).
// It checks the `domains:read` scope, and the account comes from the caller. A sender is part of
// the sending setup of a domain, so it uses the domain scope. A `domainId` of another account, or
// one that does not exist, matches nothing: the answer is an empty page for both. Reading is not
// written to the activity log.
export async function listSendersAs(
  db: Db,
  caller: KeyCaller,
  input: ListSendersInput,
): Promise<ListSendersResult> {
  if (!caller.scopes.includes("domains:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read domains. Use a key with the domains:read scope.",
      },
    };
  }
  const request = readPage(input, SENDER_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({
      id: senderIdentities.id,
      domainId: senderIdentities.domainId,
      fromEmail: senderIdentities.fromEmail,
      fromName: senderIdentities.fromName,
      createdAt: senderIdentities.createdAt,
      createdAtText: timeText(senderIdentities.createdAt),
    })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.accountId, caller.accountId),
        input.domainId === undefined ? undefined : eq(senderIdentities.domainId, input.domainId),
        input.since === undefined ? undefined : gte(senderIdentities.createdAt, input.since),
        input.until === undefined ? undefined : lt(senderIdentities.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${senderIdentities.createdAt}, ${senderIdentities.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two senders made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(senderIdentities.createdAt), desc(senderIdentities.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    senders: page.map(({ createdAtText: _time, ...sender }) => sender),
    nextCursor,
  };
}

export type GetSenderResult = { ok: true; sender: SenderRead } | { ok: false; error: ServiceError };

// Reads one sender identity of the caller's account by its ID (D-070). A sender of another account
// gets the same answer as a sender that does not exist: `sender_not_found`. There is no read by
// address, because an address in a URL would reach the logs of every proxy on the way.
export async function getSenderAs(
  db: Db,
  caller: KeyCaller,
  input: { senderId: string },
): Promise<GetSenderResult> {
  if (!caller.scopes.includes("domains:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read domains. Use a key with the domains:read scope.",
      },
    };
  }
  const [row] = await db
    .select({
      id: senderIdentities.id,
      domainId: senderIdentities.domainId,
      fromEmail: senderIdentities.fromEmail,
      fromName: senderIdentities.fromName,
      createdAt: senderIdentities.createdAt,
    })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.accountId, caller.accountId),
        eq(senderIdentities.id, input.senderId),
      ),
    );
  if (!row) {
    return {
      ok: false,
      error: {
        code: "sender_not_found",
        message: "No sender with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }
  return { ok: true, sender: row };
}
