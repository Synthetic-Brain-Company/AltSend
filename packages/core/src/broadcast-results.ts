import {
  activityLogEntries,
  and,
  broadcasts,
  count,
  type Db,
  eq,
  messages,
  sql,
} from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { type BroadcastEngagement, countBroadcastEngagement } from "./record-engagement.js";
import type { ServiceError } from "./send-transactional.js";
import type { QueuedMessage } from "./sweep-queued.js";

// Results of a broadcast, and the end of a broadcast (D-107).
//
// A broadcast is `sending` from the moment the approved send saved its emails (D-105). It becomes
// `sent` when no email of it is still `queued`: each one was handed to SES, or it failed. That does
// not mean that every email arrived. A later bounce or complaint changes the email, never the
// broadcast, and the results show it.
//
// Nothing here sends mail, holds mail or touches the approval. The status change is one
// statement that only moves `sending` to `sent`, so it is safe to run twice and it never undoes
// anything.

const BROADCAST_ID = /^bct_[0-9A-Za-z]{24}$/;

type Failure = { ok: false; error: ServiceError };

const readScope = (): Failure => ({
  ok: false,
  error: {
    code: "missing_scope",
    message: "This API key cannot read broadcasts. Use a key with the broadcasts:read scope.",
  },
});
const notFound = (): Failure => ({
  ok: false,
  error: {
    code: "broadcast_not_found",
    message: "No broadcast with this ID. Check the ID and try again.",
    field: "id",
  },
});

// Turns the broadcast of one email from `sending` to `sent`, when none of its emails is still
// queued. Call it after an email reached its end: sent, failed, or a repeat job for an email that
// is not queued any more. A repeat job also finishes a broadcast that a failed call left open.
//
// One statement finds the broadcast from the email, so a transactional email, an email of another
// account and an email that does not exist change nothing. The activity log gets one entry, written
// in the same transaction, so it appears once even if two last emails finish at the same time.
// Returns true when this call finished the broadcast.
export async function finishBroadcastOfMessage(
  db: Db,
  input: { accountId: string; messageId: string },
): Promise<boolean> {
  const { accountId, messageId } = input;
  return db.transaction(async (tx) => {
    const [finished] = await tx
      .update(broadcasts)
      .set({ status: "sent", updatedAt: new Date() })
      .where(
        and(
          eq(broadcasts.accountId, accountId),
          eq(broadcasts.status, "sending"),
          sql`${broadcasts.id} = (
            select m.broadcast_id from messages m
            where m.account_id = ${accountId} and m.id = ${messageId}
          )`,
          sql`not exists (
            select 1 from messages q
            where q.account_id = ${broadcasts.accountId}
              and q.broadcast_id = ${broadcasts.id}
              and q.status = 'queued'
          )`,
        ),
      )
      .returning({ id: broadcasts.id });
    if (!finished) return false;
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "system",
      actorId: null,
      action: "broadcast.sent",
      targetType: "broadcast",
      targetId: finished.id,
    });
    return true;
  });
}

// The same for a list of emails, such as the claims that the sweep failed (D-036).
export async function finishBroadcastsOfMessages(
  db: Db,
  entries: readonly QueuedMessage[],
): Promise<void> {
  for (const entry of entries) await finishBroadcastOfMessage(db, entry);
}

export const RESULT_STATUSES = [
  "queued",
  "sent",
  "delivered",
  "bounced",
  "complained",
  "failed",
] as const;

export type BroadcastResults = {
  id: string;
  status: string;
  // Every email that the send saved. It is the sum of the counts.
  recipients: number;
  // How many emails are in each state. `sent` means that SES took the email and nothing more is
  // known yet.
  counts: Record<(typeof RESULT_STATUSES)[number], number>;
  // Why the failed emails failed, most common first. A code, never a person's address.
  failures: { code: string; count: number }[];
  // What people did with the emails (D-142). Each number counts emails, not events: an email that
  // was opened five times counts once. An open or a click that looks like a program (a link
  // scanner, a mail privacy proxy, or a fetch that came too soon) is counted apart and never in
  // `opened` or `clicked` (D-136). All four are 0 when tracking is off or nobody opened anything.
  engagement: BroadcastEngagement;
};

export type GetBroadcastResultsResult = { ok: true; results: BroadcastResults } | Failure;

// What happened to the emails of one broadcast. It needs `broadcasts:read`. It reads only. Another
// account's broadcast answers the same as one that does not exist.
export async function getBroadcastResultsAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string },
): Promise<GetBroadcastResultsResult> {
  if (!caller.scopes.includes("broadcasts:read")) return readScope();
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  const [broadcast] = await db
    .select({ id: broadcasts.id, status: broadcasts.status })
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, caller.accountId), eq(broadcasts.id, input.broadcastId)));
  if (!broadcast) return notFound();

  const rows = await db
    .select({ status: messages.status, code: messages.failureCode, total: count() })
    .from(messages)
    .where(
      and(eq(messages.accountId, caller.accountId), eq(messages.broadcastId, input.broadcastId)),
    )
    .groupBy(messages.status, messages.failureCode);

  const counts = Object.fromEntries(RESULT_STATUSES.map((name) => [name, 0])) as Record<
    (typeof RESULT_STATUSES)[number],
    number
  >;
  const failures: { code: string; count: number }[] = [];
  for (const row of rows) {
    counts[row.status] += row.total;
    if (row.status === "failed" && row.code !== null) {
      failures.push({ code: row.code, count: row.total });
    }
  }
  // Only emails that are `failed` now are listed. An email that failed with `outcome_unknown` and
  // was moved on by a later delivery event keeps its code in the table, but it is not a failure.
  failures.sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  const recipients = RESULT_STATUSES.reduce((sum, name) => sum + counts[name], 0);

  const engagement = await countBroadcastEngagement(db, {
    accountId: caller.accountId,
    broadcastId: input.broadcastId,
  });
  return {
    ok: true,
    results: {
      id: broadcast.id,
      status: broadcast.status,
      recipients,
      counts,
      failures,
      engagement,
    },
  };
}
