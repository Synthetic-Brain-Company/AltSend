import { activityLogEntries, and, broadcasts, type Db, eq, isNull, messages } from "@altsend/db";
import { asPerson, type KeyCaller } from "./api-keys.js";
import type { ServiceError } from "./send-transactional.js";

// Stops a broadcast that is sending (D-115). It needs `broadcasts:write`. Stopping is the safe
// direction: nothing is sent, held, approved or released by it, so it needs no person to approve
// it, and a key at its daily limit may still do it, as it may still stop itself (D-100). It
// changes only marketing emails of this one broadcast. A transactional email is never touched.
//
// What it does, in one transaction, with the broadcast row locked:
//   - Every email of the broadcast that is still `queued` and that no worker has claimed fails
//     with the code `broadcast_cancelled`. The results of the broadcast show them as failed.
//   - An email that a worker already claimed is not touched. It finishes as it would have, because
//     SES may already have it. Taking it back could make it go twice or hide an email that went.
//   - The broadcast becomes `cancelled`. It never goes back, and it cannot be sent again: make a
//     new draft. The delivery job also fails any email of a cancelled broadcast that is still
//     queued, so an email that comes back from a hold after the cancel still does not go out.
//   - One log entry by the key, with the broadcast ID. It never holds an address or a count of
//     people.
//
// Safe to repeat: a broadcast that is cancelled answers `changed: false` and changes nothing.
// A broadcast of another account answers the same as one that does not exist.

const BROADCAST_ID = /^bct_[0-9A-Za-z]{24}$/;

export const CANCELLED_FAILURE_CODE = "broadcast_cancelled";

export type CancelBroadcastResult =
  | {
      ok: true;
      broadcastId: string;
      status: "cancelled";
      // False when the broadcast was cancelled already.
      changed: boolean;
      // How many emails were stopped by this call.
      cancelledEmails: number;
    }
  | { ok: false; error: ServiceError };

type Failure = { ok: false; error: ServiceError };

const fail = (code: ServiceError["code"], message: string, field?: string): Failure => ({
  ok: false,
  error: field === undefined ? { code, message } : { code, message, field },
});

const notFound = () =>
  fail("broadcast_not_found", "No broadcast with this ID. Check the ID and try again.", "id");

export async function cancelBroadcastAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string },
): Promise<CancelBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:write")) {
    return fail(
      "missing_scope",
      "This API key cannot cancel broadcasts. Use a key with the broadcasts:write scope.",
    );
  }
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  const { accountId } = caller;
  return db.transaction(async (tx): Promise<CancelBroadcastResult> => {
    // The row is locked until the end. The job that finishes a broadcast waits for this, and then
    // finds a broadcast that is no longer `sending`.
    const [row] = await tx
      .select({ id: broadcasts.id, status: broadcasts.status })
      .from(broadcasts)
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)))
      .for("update");
    if (!row) return notFound();
    const broadcastId = row.id;
    if (row.status === "cancelled") {
      return {
        ok: true,
        broadcastId,
        status: "cancelled",
        changed: false,
        cancelledEmails: 0,
      };
    }
    if (row.status !== "sending") {
      return fail(
        "broadcast_not_sending",
        "This broadcast is not sending. Only a broadcast that is sending can be cancelled. A draft can be discarded.",
        "id",
      );
    }
    const stopped = await tx
      .update(messages)
      .set({ status: "failed", failureCode: CANCELLED_FAILURE_CODE })
      .where(
        and(
          eq(messages.accountId, accountId),
          eq(messages.broadcastId, row.id),
          eq(messages.stream, "marketing"),
          eq(messages.status, "queued"),
          isNull(messages.sendingStartedAt),
        ),
      )
      .returning({ id: messages.id });
    await tx
      .update(broadcasts)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, row.id)));
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "broadcast.cancelled",
      targetType: "broadcast",
      targetId: row.id,
    });
    return {
      ok: true,
      broadcastId,
      status: "cancelled",
      changed: true,
      cancelledEmails: stopped.length,
    };
  });
}
