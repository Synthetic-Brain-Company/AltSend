import { and, approvalRequests, broadcasts, type Db, eq, or, sql } from "@altsend/db";

// True when a draft of this sender has a request to send that is waiting, or approved and not yet
// used. The person said yes to that draft with the name as it was.
export async function hasOpenSendApproval(
  db: Pick<Db, "select">,
  accountId: string,
  senderId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .innerJoin(
      broadcasts,
      and(
        eq(broadcasts.accountId, approvalRequests.accountId),
        sql`${approvalRequests.subjectId} like ${broadcasts.id} || '.r%'`,
      ),
    )
    .where(
      and(
        eq(approvalRequests.accountId, accountId),
        eq(approvalRequests.kind, "broadcast_send"),
        eq(approvalRequests.subjectType, "broadcast"),
        or(
          eq(approvalRequests.status, "pending"),
          and(eq(approvalRequests.status, "approved"), sql`${approvalRequests.usedAt} is null`),
        ),
        eq(broadcasts.senderId, senderId),
        eq(broadcasts.status, "draft"),
      ),
    )
    .limit(1);
  return row !== undefined;
}
