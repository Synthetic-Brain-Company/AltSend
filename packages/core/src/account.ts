import { accounts, and, count, type Db, domains, eq, ne } from "@altsend/db";
import type { ApiKeyApprovalMode, KeyCaller } from "./api-keys.js";
import { countChangesToday } from "./key-control.js";
import { readStreamStatuses, type StreamStatus } from "./read-streams.js";
import type { ServiceError } from "./send-transactional.js";

// Three reads about the account of the caller (D-128): who it is, what limits apply, and whether
// it can send. They only read. Nothing in the send path reads them, so nothing here can hold,
// delay or block an email, and a transactional email is never held by a limit (CLAUDE.md, rule 3).
// All three need `account:read`. The account comes from the caller and from nowhere else.
// Reading is not written to the activity log.

function missingScope(): { ok: false; error: ServiceError } {
  return {
    ok: false,
    error: {
      code: "missing_scope",
      message: "This API key cannot read the account. Use a key with the account:read scope.",
    },
  };
}

export type AccountRead = { id: string; name: string; createdAt: Date };

export type GetAccountResult =
  { ok: true; account: AccountRead } | { ok: false; error: ServiceError };

// Says who the account of the caller is: its ID, its name and when it was made.
export async function getAccountAs(db: Db, caller: KeyCaller): Promise<GetAccountResult> {
  if (!caller.scopes.includes("account:read")) return missingScope();
  const [row] = await db
    .select({ id: accounts.id, name: accounts.name, createdAt: accounts.createdAt })
    .from(accounts)
    .where(eq(accounts.id, caller.accountId));
  // A key whose account is gone cannot exist. If it does, it is a fault of ours, not of the caller.
  if (!row) throw new Error("The account of the key was not found.");
  return { ok: true, account: row };
}

export type LimitsRead = {
  // The limit of active contacts that is set, or null when none is set. It is a number to show:
  // it never holds or blocks an email (D-104).
  activeContacts: { limit: number | null };
  // The controls of the key that makes this call (D-100).
  key: {
    approvalMode: ApiKeyApprovalMode;
    // The most changes this key may make in one UTC day, or null for no limit.
    dailyWriteLimit: number | null;
    // The changes it made today. Sending mail and the two ways to make a key safer do not count.
    usedToday: number;
    // The limit minus `usedToday`, never below 0, or null with no limit.
    remainingToday: number | null;
    // The time the key stops working, or null for a key that does not expire.
    expiresAt: Date | null;
  };
};

export type GetLimitsInput = {
  // From the settings of the Worker. Plans are not built yet.
  activeContactsLimit: number | null;
  now?: Date;
};

export type GetLimitsResult = { ok: true; limits: LimitsRead } | { ok: false; error: ServiceError };

// Says which limits apply to the caller. The numbers about the key are the ones that the daily
// limit check uses (D-100), so what this shows is what the next change will meet.
export async function getLimitsAs(
  db: Db,
  caller: KeyCaller,
  input: GetLimitsInput,
): Promise<GetLimitsResult> {
  if (!caller.scopes.includes("account:read")) return missingScope();
  const dailyWriteLimit = caller.dailyWriteLimit ?? null;
  const usedToday = await countChangesToday(db, caller, input.now);
  return {
    ok: true,
    limits: {
      activeContacts: { limit: input.activeContactsLimit },
      key: {
        approvalMode: caller.approvalMode ?? "pending_approval",
        dailyWriteLimit,
        usedToday,
        remainingToday: dailyWriteLimit === null ? null : Math.max(0, dailyWriteLimit - usedToday),
        expiresAt: caller.expiresAt ?? null,
      },
    },
  };
}

export type SendingRead = {
  // The sending domains of the account that were not removed, by where they stand.
  domains: { verified: number; pending: number; failed: number };
  // Both streams, with the active pause of each, if any (D-064).
  streams: StreamStatus[];
};

export type GetSendingResult =
  { ok: true; sending: SendingRead } | { ok: false; error: ServiceError };

// Says whether the account is set up to send: how many domains are verified, and whether a stream
// is paused. It decides nothing. The checks that really stop an email live in the send code.
export async function getSendingAs(db: Db, caller: KeyCaller): Promise<GetSendingResult> {
  if (!caller.scopes.includes("account:read")) return missingScope();
  const rows = await db
    .select({ status: domains.status, total: count() })
    .from(domains)
    .where(and(eq(domains.accountId, caller.accountId), ne(domains.status, "removed")))
    .groupBy(domains.status);
  const total = (status: "verified" | "pending" | "failed") =>
    rows.find((row) => row.status === status)?.total ?? 0;
  return {
    ok: true,
    sending: {
      domains: { verified: total("verified"), pending: total("pending"), failed: total("failed") },
      streams: await readStreamStatuses(db, caller.accountId),
    },
  };
}
