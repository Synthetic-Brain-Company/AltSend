import { and, apiKeys, type Db, desc, eq, gte, isNotNull, isNull, lt, sql } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import type { ServiceError } from "./send-transactional.js";

const KEY_ID = /^key_[0-9A-Za-z]{24}$/;

// What a customer may see about one API key (D-067): enough to tell keys apart and to know what
// each may do. The secret is never saved, and its hash never leaves the database. Only the last 4
// characters are shown (CLAUDE.md, rule 5).
export type KeyRead = {
  id: string;
  name: string;
  // The last 4 characters of the secret.
  last4: string;
  scopes: string[];
  createdAt: Date;
  // The time a person revoked the key, or null while it works.
  revokedAt: Date | null;
  // The controls of the key (D-100). `pausedAt` is the time the kill switch was used, or null.
  // `approvalMode` says what the key does when an action needs a person to approve it.
  // `dailyWriteLimit` is the most changes the key may make in one UTC day, or null for no limit.
  pausedAt: Date | null;
  approvalMode: "pending_approval" | "blocked";
  dailyWriteLimit: number | null;
  // The time the key stops working (D-118), or null for a key that does not expire. A key that
  // was rotated with a time for the old key to stop has it too (D-117).
  expiresAt: Date | null;
};

export type ListKeysInput = {
  limit?: number;
  // The `nextCursor` of the page before.
  cursor?: string;
  // Only keys that work, or only keys that were revoked.
  status?: "active" | "revoked";
  // Only keys made at or after this time.
  since?: Date;
  // Only keys made before this time.
  until?: Date;
};

export type ListKeysResult =
  { ok: true; keys: KeyRead[]; nextCursor: string | null } | { ok: false; error: ServiceError };

// Lists the API keys of the caller's account, newest first, one page at a time (D-067). It checks
// the `keys:read` scope, and the account comes from the caller. Reading is not written to the
// activity log. A revoked key stays in the list, so the activity log still points at a key that
// can be found.
export async function listKeysAs(
  db: Db,
  caller: KeyCaller,
  input: ListKeysInput,
): Promise<ListKeysResult> {
  if (!caller.scopes.includes("keys:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read API keys. Use a key with the keys:read scope.",
      },
    };
  }
  const request = readPage(input, KEY_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    // Each column is named, so the hash is never read, and no later change to the table can leak
    // a new column through this list.
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      last4: apiKeys.last4,
      scopes: apiKeys.scopes,
      createdAt: apiKeys.createdAt,
      revokedAt: apiKeys.revokedAt,
      pausedAt: apiKeys.pausedAt,
      approvalMode: apiKeys.approvalMode,
      dailyWriteLimit: apiKeys.dailyWriteLimit,
      expiresAt: apiKeys.expiresAt,
      createdAtText: timeText(apiKeys.createdAt),
    })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.accountId, caller.accountId),
        input.status === undefined
          ? undefined
          : input.status === "active"
            ? isNull(apiKeys.revokedAt)
            : isNotNull(apiKeys.revokedAt),
        input.since === undefined ? undefined : gte(apiKeys.createdAt, input.since),
        input.until === undefined ? undefined : lt(apiKeys.createdAt, input.until),
        after === null
          ? undefined
          : sql`(${apiKeys.createdAt}, ${apiKeys.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two keys made in the same microsecond. It is never used as
    // an order by itself.
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    keys: page.map(({ createdAtText: _time, ...key }) => key),
    nextCursor,
  };
}

export type GetKeyResult = { ok: true; key: KeyRead } | { ok: false; error: ServiceError };

// Reads one API key of the caller's account by its ID (D-072). A key of another account gets the
// same answer as a key that does not exist: `key_not_found`. A revoked key can be read, with its
// `revokedAt`. The secret is not saved and the hash is never read, so neither can be shown.
export async function getKeyAs(
  db: Db,
  caller: KeyCaller,
  input: { keyId: string },
): Promise<GetKeyResult> {
  if (!caller.scopes.includes("keys:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read API keys. Use a key with the keys:read scope.",
      },
    };
  }
  const [row] = await db
    // Each column is named, so the hash is never read.
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      last4: apiKeys.last4,
      scopes: apiKeys.scopes,
      createdAt: apiKeys.createdAt,
      revokedAt: apiKeys.revokedAt,
      pausedAt: apiKeys.pausedAt,
      approvalMode: apiKeys.approvalMode,
      dailyWriteLimit: apiKeys.dailyWriteLimit,
      expiresAt: apiKeys.expiresAt,
    })
    .from(apiKeys)
    .where(and(eq(apiKeys.accountId, caller.accountId), eq(apiKeys.id, input.keyId)));
  if (!row) {
    return {
      ok: false,
      error: {
        code: "key_not_found",
        message: "No API key with this ID. Check the ID and try again.",
        field: "id",
      },
    };
  }
  return { ok: true, key: row };
}
