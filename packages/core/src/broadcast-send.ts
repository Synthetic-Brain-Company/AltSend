import {
  activityLogEntries,
  and,
  broadcasts,
  contacts,
  type Db,
  domains,
  eq,
  isNull,
  messages,
  senderIdentities,
  streamPauses,
} from "@altsend/db";
import { type KeyCaller, mayAskApproval } from "./api-keys.js";
import { useApproval } from "./approvals.js";
import { audienceCondition, audienceRule } from "./broadcasts.js";
import { checkWriteLimit } from "./key-control.js";
import { savedRule } from "./segment-rule.js";
import type { ServiceError } from "./send-transactional.js";

// Sends a broadcast that a person approved (D-105). This is the only code that makes the emails of
// a broadcast. It never calls SES and never waits on a queue: it saves one queued email for each
// person who has a stored opt-in, in one transaction, and gives the IDs back. The door queues them
// afterward. The delivery itself is a later piece (D-106).
//
// "Agents prepare, people approve" (CLAUDE.md, rule 2). The send uses the approval gate in the same
// transaction as the emails (D-098): `useApproval` finds an approved request for exactly this
// draft and this revision, and marks it as used. If anything after that fails, the transaction is
// rolled back, and the approval is free again. A draft, an approval and a revision that do not
// match cannot send.

const BROADCAST_ID = /^bct_[0-9A-Za-z]{24}$/;
// How many emails one insert saves. A bigger send is saved in several inserts, in one transaction.
const INSERT_CHUNK = 1000;

export type SendBroadcastInput = { broadcastId: string };

export type SendBroadcastResult =
  | {
      ok: true;
      broadcastId: string;
      revision: number;
      // How many emails were saved. Each one is a person with a stored opt-in and no suppression.
      recipients: number;
      // The saved emails, for the door to queue.
      messageIds: string[];
    }
  | { ok: false; error: ServiceError };

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

// Gives the approval back: it is thrown inside the transaction, so nothing is kept.
class Rollback extends Error {
  constructor(readonly error: ServiceError) {
    super(error.code);
  }
}

const notFound = () =>
  fail("broadcast_not_found", "No broadcast with this ID. Check the ID and try again.", "id");

export async function sendBroadcastAs(
  db: Db,
  caller: KeyCaller,
  input: SendBroadcastInput,
): Promise<SendBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:send")) {
    return fail(
      "missing_scope",
      "This API key cannot send broadcasts. Use a key with the broadcasts:send scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  if (!mayAskApproval(caller)) {
    return fail(
      "approval_required",
      "A broadcast send needs a person to approve it, and this API key cannot ask for approval. Ask a person to send it, or use a key that can ask.",
    );
  }

  const { accountId } = caller;
  try {
    return await db.transaction(async (tx): Promise<SendBroadcastResult> => {
      // The row is locked until the end. Two sends of the same draft at once wait for each other,
      // and the second one finds a broadcast that is no longer a draft.
      const [row] = await tx
        .select({
          id: broadcasts.id,
          status: broadcasts.status,
          revision: broadcasts.revision,
          senderId: broadcasts.senderId,
          subject: broadcasts.subject,
          listId: broadcasts.listId,
          audienceRule: broadcasts.audienceRule,
        })
        .from(broadcasts)
        .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)))
        .for("update");
      if (!row) return notFound();
      if (row.status !== "draft") {
        return fail(
          "broadcast_not_draft",
          "This broadcast is not a draft: it was discarded, or it is already sending. Make a new draft.",
          "id",
        );
      }

      const [sender] = await tx
        .select({
          domainId: senderIdentities.domainId,
          fromEmail: senderIdentities.fromEmail,
          fromName: senderIdentities.fromName,
          domainStatus: domains.status,
        })
        .from(senderIdentities)
        .innerJoin(
          domains,
          and(
            eq(domains.accountId, senderIdentities.accountId),
            eq(domains.id, senderIdentities.domainId),
          ),
        )
        .where(
          and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, row.senderId)),
        );
      if (sender?.domainStatus !== "verified") {
        return fail(
          "sender_domain_not_verified",
          "The sending domain of this broadcast is not verified. Finish the domain setup, or choose another sender, then try again.",
          "senderId",
        );
      }

      // Only the pause of the marketing stream stops a broadcast. A transactional pause does not.
      const [paused] = await tx
        .select({ id: streamPauses.id })
        .from(streamPauses)
        .where(
          and(
            eq(streamPauses.accountId, accountId),
            eq(streamPauses.stream, "marketing"),
            isNull(streamPauses.liftedAt),
          ),
        );
      if (paused) {
        return fail(
          "stream_paused",
          "Marketing sending is paused for this account. Check your email for the reason, or contact support.",
        );
      }

      // The approval is used last among the checks, so a send that cannot happen never uses it.
      const used = await useApproval(tx, {
        accountId,
        actor: { type: "key", id: caller.keyId },
        kind: "broadcast_send",
        subjectType: "broadcast",
        subjectId: `${row.id}.r${row.revision}`,
      });
      if (!used.ok) return used;

      const people = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            audienceCondition(accountId, row.listId),
            audienceRule(row.audienceRule == null ? null : savedRule(row.audienceRule)),
          ),
        );
      const messageIds: string[] = [];
      for (let start = 0; start < people.length; start += INSERT_CHUNK) {
        const saved = await tx
          .insert(messages)
          .values(
            people.slice(start, start + INSERT_CHUNK).map((person) => ({
              accountId,
              domainId: sender.domainId,
              contactId: person.id,
              stream: "marketing" as const,
              fromAddress: sender.fromEmail,
              fromName: sender.fromName,
              subject: row.subject,
              broadcastId: row.id,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: messages.id });
        for (const message of saved) messageIds.push(message.id);
      }
      if (messageIds.length === 0) {
        throw new Rollback({
          code: "broadcast_no_recipients",
          message:
            "Nobody has a stored opt-in and no suppression, so there is nobody to send this to. Add subscribed contacts first.",
        });
      }

      await tx
        .update(broadcasts)
        .set({ status: "sending", updatedAt: new Date() })
        .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, row.id)));
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        actorId: caller.keyId,
        action: "broadcast.send_started",
        targetType: "broadcast",
        targetId: row.id,
      });
      return {
        ok: true,
        broadcastId: row.id,
        revision: row.revision,
        recipients: messageIds.length,
        messageIds,
      };
    });
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }
}
