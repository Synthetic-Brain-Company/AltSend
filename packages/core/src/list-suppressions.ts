import { and, type Db, desc, eq, sql, suppressions } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { ServiceError } from "./send-transactional.js";

const SUPPRESSION_ID = /^sup_[0-9A-Za-z]{24}$/;

// What a customer may see about one suppressed address (D-063): the address, why it is blocked,
// and what it blocks. An unsubscribe blocks marketing only. A bounce, a complaint or a manual
// block stops all mail (D-016).
export type SuppressionRead = {
  id: string;
  email: string;
  reason: "unsubscribe" | "bounce" | "complaint" | "manual";
  scope: "all" | "marketing";
  createdAt: Date;
};

export type ListSuppressionsInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  reason?: SuppressionRead["reason"];
  scope?: SuppressionRead["scope"];
};

export type ListSuppressionsResult =
  | { ok: true; suppressions: SuppressionRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

// Lists the suppressed addresses of the caller's account, newest first, one page at a time
// (D-063). It checks the `contacts:read` scope, and the account comes from the caller. This is
// the same kind of data as the contact list, so it uses the same scope. Reading is not written to
// the activity log.
export async function listSuppressionsAs(
  db: Db,
  caller: KeyCaller,
  input: ListSuppressionsInput,
): Promise<ListSuppressionsResult> {
  if (!caller.scopes.includes("contacts:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read suppressions. Use a key with the contacts:read scope.",
      },
    };
  }
  const request = readPage(input, SUPPRESSION_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({
      id: suppressions.id,
      email: suppressions.email,
      reason: suppressions.reason,
      scope: suppressions.scope,
      createdAt: suppressions.createdAt,
      createdAtText: timeText(suppressions.createdAt),
    })
    .from(suppressions)
    .where(
      and(
        eq(suppressions.accountId, caller.accountId),
        input.reason === undefined ? undefined : eq(suppressions.reason, input.reason),
        input.scope === undefined ? undefined : eq(suppressions.scope, input.scope),
        after === null
          ? undefined
          : sql`(${suppressions.createdAt}, ${suppressions.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two entries made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(suppressions.createdAt), desc(suppressions.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    suppressions: page.map(({ createdAtText: _time, ...entry }) => entry),
    nextCursor,
  };
}
