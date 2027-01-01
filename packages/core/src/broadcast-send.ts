import {
  activityLogEntries,
  and,
  asc,
  broadcasts,
  contacts,
  type Db,
  domains,
  eq,
  isNotNull,
  isNull,
  lte,
  messages,
  senderIdentities,
  sql,
  streamPauses,
} from "@altsend/db";
import { actorOf, asPerson, type KeyCaller, mayAskApproval } from "./api-keys.js";
import { useApproval } from "./approvals.js";
import { audienceCondition, audienceRule } from "./broadcasts.js";
import { checkWriteLimit } from "./key-control.js";
import { ceilingMonthStart, reachedCeiling } from "./marketing-ceiling.js";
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

// What a send takes: the ID, and the marketing ceiling (D-131). The door reads the ceiling from
// the settings and passes it, so the call itself stays the same for a caller. `null` or nothing
// means no ceiling.
export type SendBroadcastAsInput = SendBroadcastInput & { marketingCeiling?: number | null };

export type SendBroadcastResult =
  | {
      ok: true;
      broadcastId: string;
      revision: number;
      // How many emails were saved. Each one is a person with a stored opt-in and no suppression.
      recipients: number;
      // The saved emails, for the door to queue.
      messageIds: string[];
      // How many people with a stored opt-in were left out, because each had got the most
      // marketing emails that one person may get this month (D-131). 0 when there is no ceiling.
      skippedByCeiling: number;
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
  input: SendBroadcastAsInput,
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
          scheduledFor: broadcasts.scheduledFor,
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
      // A person approved a draft with a send time for that time. A call that sends it now would
      // send it earlier than they agreed to, so it is refused (D-127).
      if (row.scheduledFor !== null) {
        return fail(
          "broadcast_scheduled",
          "This draft has a send time, so it is not sent by a call. Use the schedule route, or take the time away with scheduledFor null.",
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
        actor: actorOf(caller),
        kind: "broadcast_send",
        subjectType: "broadcast",
        subjectId: `${row.id}.r${row.revision}`,
      });
      if (!used.ok) return used;

      const saved = await saveMessages(tx, accountId, row, sender, {
        ceiling: input.marketingCeiling ?? null,
        now: new Date(),
      });
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "broadcast.send_started",
        targetType: "broadcast",
        targetId: row.id,
      });
      return {
        ok: true,
        broadcastId: row.id,
        revision: row.revision,
        recipients: saved.messageIds.length,
        messageIds: saved.messageIds,
        skippedByCeiling: saved.skipped,
      };
    });
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }
}

type SendTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// The emails of a broadcast, saved in the transaction of the caller, and the broadcast set to
// `sending`. A caller uses this only after its own checks and after the approval gate said yes. If
// nobody is left to send to, it throws `Rollback`, so the caller's transaction ends and the
// approval is free again.
//
// This is the one place that chooses the people of a marketing send, so it is the one place that
// applies the marketing ceiling (D-131). A person who already got `ceiling` marketing emails this
// month (UTC) is left out, and the number of people left out is given back. The count comes from
// the send records. With a ceiling, two sends of one account wait for each other here, so two
// broadcasts at the same moment cannot both give a person the last email.
async function saveMessages(
  tx: SendTx,
  accountId: string,
  row: {
    id: string;
    subject: string;
    listId: string | null;
    audienceRule: { conditions: unknown[] } | null;
  },
  sender: { domainId: string; fromEmail: string; fromName: string | null },
  limits: { ceiling: number | null; now: Date },
): Promise<{ messageIds: string[]; skipped: number }> {
  const audience = and(
    audienceCondition(accountId, row.listId),
    audienceRule(row.audienceRule == null ? null : savedRule(row.audienceRule)),
  );
  let skipped = 0;
  let people: { id: string }[];
  if (limits.ceiling === null) {
    people = await tx.select({ id: contacts.id }).from(contacts).where(audience);
  } else {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ceiling:${accountId}`}))`);
    const since = ceilingMonthStart(limits.now);
    const over = reachedCeiling(limits.ceiling, since);
    people = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(audience, sql`not ${over}`));
    const [left] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(contacts)
      .where(and(audience, over));
    skipped = left?.count ?? 0;
  }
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
        skipped > 0
          ? "Everyone with a stored opt-in has already got the most marketing emails that one person may get this month. Try again next month."
          : "Nobody has a stored opt-in and no suppression, so there is nobody to send this to. Add subscribed contacts first.",
    });
  }
  await tx
    .update(broadcasts)
    .set({ status: "sending", updatedAt: new Date() })
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, row.id)));
  return { messageIds, skipped };
}

export type ScheduleBroadcastResult =
  | {
      ok: true;
      // False when the draft was armed already, so a repeat of the call changes nothing.
      changed: boolean;
      broadcastId: string;
      revision: number;
      scheduledFor: Date;
    }
  | { ok: false; error: ServiceError };

// Arms a draft that has a send time (D-127). The approval of a person is used here, in the same
// transaction as the change, exactly as a send uses it: for this draft, this revision, and so this
// time. Nothing is saved for the people yet. The draft stays a draft, now with an approval on it,
// and a timed job sends it when its time comes. An edit of the draft ends the arming, because
// the approval was for the old revision.
export async function scheduleBroadcastAs(
  db: Db,
  caller: KeyCaller,
  input: SendBroadcastInput,
): Promise<ScheduleBroadcastResult> {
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
  return db.transaction(async (tx): Promise<ScheduleBroadcastResult> => {
    const [row] = await tx
      .select({
        id: broadcasts.id,
        status: broadcasts.status,
        revision: broadcasts.revision,
        senderId: broadcasts.senderId,
        scheduledFor: broadcasts.scheduledFor,
        armed: sql<boolean>`${broadcasts.scheduleApprovalId} is not null`,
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
    if (row.scheduledFor === null) {
      return fail(
        "invalid_broadcast",
        "This draft has no send time. Set scheduledFor on the draft, or send it now.",
        "scheduledFor",
      );
    }
    if (row.armed) {
      return {
        ok: true,
        changed: false,
        broadcastId: row.id,
        revision: row.revision,
        scheduledFor: row.scheduledFor,
      };
    }
    if (row.scheduledFor.getTime() <= Date.now()) {
      return fail(
        "invalid_broadcast",
        "The send time has passed. Set a later scheduledFor, ask for approval again, then try again.",
        "scheduledFor",
      );
    }
    const [sender] = await tx
      .select({ domainStatus: domains.status })
      .from(senderIdentities)
      .innerJoin(
        domains,
        and(
          eq(domains.accountId, senderIdentities.accountId),
          eq(domains.id, senderIdentities.domainId),
        ),
      )
      .where(and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, row.senderId)));
    if (sender?.domainStatus !== "verified") {
      return fail(
        "sender_domain_not_verified",
        "The sending domain of this broadcast is not verified. Finish the domain setup, or choose another sender, then try again.",
        "senderId",
      );
    }
    const used = await useApproval(tx, {
      accountId,
      actor: actorOf(caller),
      kind: "broadcast_send",
      subjectType: "broadcast",
      subjectId: `${row.id}.r${row.revision}`,
    });
    if (!used.ok) return used;
    await tx
      .update(broadcasts)
      .set({ scheduleApprovalId: used.approvalId, updatedAt: new Date() })
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, row.id)));
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      ...asPerson(caller),
      actorId: caller.keyId,
      action: "broadcast.scheduled",
      targetType: "broadcast",
      targetId: row.id,
    });
    return {
      ok: true,
      changed: true,
      broadcastId: row.id,
      revision: row.revision,
      scheduledFor: row.scheduledFor,
    };
  });
}

export type ReleaseDueInput = {
  now: Date;
  // A draft that waited longer than this after its time is not sent. Its arming ends, and a
  // person must approve it again.
  maxLateMs: number;
  // The most drafts that one run looks at.
  limit: number;
  // The marketing ceiling (D-131), as the setting gives it. `null` or nothing means no ceiling.
  marketingCeiling?: number | null;
};

export type ReleaseDueResult = {
  // The saved emails of the drafts that started, for the Worker to put on the line.
  jobs: { accountId: string; messageId: string }[];
  started: number;
  // How many people were left out of the drafts that started, because of the marketing ceiling.
  skippedByCeiling: number;
  // Drafts that were too late, so their arming ended.
  lapsed: number;
  // Drafts that are due but could not start now: the domain is not verified, marketing is paused,
  // or nobody is left to send to. The next run tries again, until the draft is too late.
  waiting: number;
};

// Starts the drafts that a person approved for a time that has come (D-127). Only a timed job
// calls this. It does what a send does, with one difference: the approval was used when the draft
// was armed, so there is no approval to use now. It never starts a draft that is not armed, never
// one that was edited (an edit ends the arming), and it checks again, with the row locked, that
// the draft is still a draft, still armed and still due. It never touches transactional mail.
export async function releaseDueBroadcasts(
  db: Db,
  input: ReleaseDueInput,
): Promise<ReleaseDueResult> {
  const due = await db
    .select({ id: broadcasts.id, accountId: broadcasts.accountId })
    .from(broadcasts)
    .where(
      and(
        eq(broadcasts.status, "draft"),
        isNotNull(broadcasts.scheduleApprovalId),
        lte(broadcasts.scheduledFor, input.now),
      ),
    )
    .orderBy(asc(broadcasts.scheduledFor), asc(broadcasts.id))
    .limit(input.limit);

  const result: ReleaseDueResult = {
    jobs: [],
    started: 0,
    skippedByCeiling: 0,
    lapsed: 0,
    waiting: 0,
  };
  for (const item of due) {
    const outcome = await releaseOne(db, input, item.accountId, item.id);
    if (outcome.kind === "started") {
      result.started += 1;
      result.skippedByCeiling += outcome.skipped;
      for (const messageId of outcome.messageIds) {
        result.jobs.push({ accountId: item.accountId, messageId });
      }
    } else if (outcome.kind === "lapsed") result.lapsed += 1;
    else if (outcome.kind === "waiting") result.waiting += 1;
  }
  return result;
}

type ReleaseOutcome =
  | { kind: "started"; messageIds: string[]; skipped: number }
  | { kind: "lapsed" }
  | { kind: "waiting" }
  | { kind: "skipped" };

async function releaseOne(
  db: Db,
  input: ReleaseDueInput,
  accountId: string,
  broadcastId: string,
): Promise<ReleaseOutcome> {
  try {
    return await db.transaction(async (tx): Promise<ReleaseOutcome> => {
      const [row] = await tx
        .select({
          id: broadcasts.id,
          status: broadcasts.status,
          senderId: broadcasts.senderId,
          subject: broadcasts.subject,
          listId: broadcasts.listId,
          audienceRule: broadcasts.audienceRule,
          scheduledFor: broadcasts.scheduledFor,
          armed: sql<boolean>`${broadcasts.scheduleApprovalId} is not null`,
        })
        .from(broadcasts)
        .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, broadcastId)))
        .for("update");
      // Another run, an edit or a discard got here first.
      if (
        row?.status !== "draft" ||
        !row.armed ||
        row.scheduledFor === null ||
        row.scheduledFor.getTime() > input.now.getTime()
      ) {
        return { kind: "skipped" };
      }

      if (input.now.getTime() - row.scheduledFor.getTime() > input.maxLateMs) {
        await tx
          .update(broadcasts)
          .set({
            scheduleApprovalId: null,
            revision: sql`${broadcasts.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, row.id)));
        await tx.insert(activityLogEntries).values({
          accountId,
          actorType: "system",
          action: "broadcast.schedule_lapsed",
          targetType: "broadcast",
          targetId: row.id,
        });
        return { kind: "lapsed" };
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
      if (sender?.domainStatus !== "verified") return { kind: "waiting" };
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
      if (paused) return { kind: "waiting" };

      const saved = await saveMessages(tx, accountId, row, sender, {
        ceiling: input.marketingCeiling ?? null,
        now: input.now,
      });
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "system",
        action: "broadcast.send_started",
        targetType: "broadcast",
        targetId: row.id,
      });
      return { kind: "started", messageIds: saved.messageIds, skipped: saved.skipped };
    });
  } catch (error) {
    if (error instanceof Rollback) return { kind: "waiting" };
    throw error;
  }
}
