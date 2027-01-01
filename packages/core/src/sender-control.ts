import {
  activityLogEntries,
  and,
  broadcasts,
  type Db,
  domains,
  eq,
  senderIdentities,
} from "@altsend/db";
import { actorOf, asPerson, type KeyCaller, mayAskApproval } from "./api-keys.js";
import { openApproval, useApproval } from "./approvals.js";
import {
  createSenderIdentity,
  MAX_FROM_NAME_LENGTH,
  REFUSED_IN_NAME,
} from "./create-sender-identity.js";
import { checkWriteLimit } from "./key-control.js";
import type { SenderRead } from "./list-senders.js";
import { hasOpenSendApproval } from "./open-send-approval.js";
import type { ServiceError } from "./send-transactional.js";

// Sender control (D-113): a key makes, renames and removes sender identities. A sender is who an
// email can come from. It needs the `domains:write` scope, because a sender is part of the
// sending setup of a domain (D-065).
//
// - **Making** a sender runs every check of `createSenderIdentity`: the domain is the account's
//   own, it is not a free mailbox, and the from address is on it.
// - **Renaming** changes the name that people see in their inbox. It is refused while an open
//   approval to send a draft of this sender waits (`sender_in_use`): a person who approved the
//   words must not find another name on the email.
// - **Removing** deletes data, so it goes through the approval gate (CLAUDE.md, rule 2, D-098).
//   A sender that any broadcast points at is kept: the broadcast is the record of who it came from.

const SENDER_ID = /^snd_[0-9A-Za-z]{24}$/;
const DOMAIN_ID = /^dom_[0-9A-Za-z]{24}$/;

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const writeScope = () =>
  fail(
    "missing_scope",
    "This API key cannot change senders. Use a key with the domains:write scope.",
  );
const notFound = () =>
  fail("sender_not_found", "No sender with this ID. Check the ID and try again.", "id");

class Rollback extends Error {
  constructor(readonly error: ServiceError) {
    super(error.code);
  }
}

const columns = {
  id: senderIdentities.id,
  domainId: senderIdentities.domainId,
  fromEmail: senderIdentities.fromEmail,
  fromName: senderIdentities.fromName,
  createdAt: senderIdentities.createdAt,
};

async function readSender(
  db: Pick<Db, "select">,
  accountId: string,
  senderId: string,
): Promise<SenderRead | undefined> {
  const [row] = await db
    .select(columns)
    .from(senderIdentities)
    .where(and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, senderId)));
  return row;
}

export type CreateSenderResult =
  // `created` is false when the same sender (same address and same name) was there already. It is
  // returned as it is.
  { ok: true; created: boolean; sender: SenderRead } | Failure;

// Makes a sender identity, or finds the same one (D-113). It needs `domains:write`. Safe to
// repeat: the same address and name twice gives one sender. The same address with another name is
// `sender_exists`: use rename for that.
export async function createSenderAs(
  db: Db,
  caller: KeyCaller,
  input: { domainId: string; fromEmail: string; fromName: string },
): Promise<CreateSenderResult> {
  if (!caller.scopes.includes("domains:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!DOMAIN_ID.test(input.domainId)) {
    return fail(
      "sender_domain_not_found",
      "This domain is not set up for your account. Add the domain first.",
      "domainId",
    );
  }
  const made = await createSenderIdentity(db, {
    accountId: caller.accountId,
    actor: actorOf(caller),
    domainId: input.domainId,
    fromEmail: input.fromEmail,
    fromName: input.fromName,
  });
  if (made.ok) {
    const sender = await readSender(db, caller.accountId, made.senderId);
    if (!sender) return notFound();
    return { ok: true, created: true, sender };
  }
  if (made.error.code !== "sender_exists") return made;
  // The address is taken. If the account has this very sender, say so and change nothing.
  const [existing] = await db
    .select(columns)
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.accountId, caller.accountId),
        eq(senderIdentities.domainId, input.domainId),
        eq(senderIdentities.fromEmail, input.fromEmail.trim().toLowerCase()),
        eq(senderIdentities.fromName, input.fromName.trim()),
      ),
    );
  if (existing) return { ok: true, created: false, sender: existing };
  return made;
}

export type RenameSenderResult =
  // `changed` is false when the sender already had this name. Nothing was written then.
  { ok: true; changed: boolean; sender: SenderRead } | Failure;

const renameBlocked = () =>
  fail(
    "sender_in_use",
    "A request to send a broadcast of this sender is waiting for a person, or was approved and not used yet. Wait until it is decided and used, or ask a person to reject it. Then rename the sender.",
    "id",
  );

// Renames a sender (D-113): the name that people see in their inbox. It needs `domains:write`. The
// rules for the name are the same as when a sender is made. The address does not change: make a
// new sender for another address.
export async function renameSenderAs(
  db: Db,
  caller: KeyCaller,
  input: { senderId: string; fromName: string },
): Promise<RenameSenderResult> {
  if (!caller.scopes.includes("domains:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!SENDER_ID.test(input.senderId)) return notFound();
  const fromName = input.fromName.trim();
  if (fromName.length === 0 || fromName.length > MAX_FROM_NAME_LENGTH) {
    return fail(
      "invalid_from_name",
      `The from name must be 1 to ${MAX_FROM_NAME_LENGTH} characters. Change it and try again.`,
      "fromName",
    );
  }
  if (REFUSED_IN_NAME.test(fromName)) {
    return fail(
      "invalid_from_name",
      "The from name cannot have line breaks, control characters, characters that change the text direction, @, < or >. Remove them and try again.",
      "fromName",
    );
  }
  const { accountId } = caller;
  const current = await readSender(db, accountId, input.senderId);
  if (!current) return notFound();
  if (current.fromName === fromName) return { ok: true, changed: false, sender: current };
  if (await hasOpenSendApproval(db, accountId, input.senderId)) return renameBlocked();

  try {
    await db.transaction(async (tx) => {
      // The sender row is locked, and the check is made again: a request may have come in since.
      const [locked] = await tx
        .select({ id: senderIdentities.id })
        .from(senderIdentities)
        .where(
          and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, input.senderId)),
        )
        .for("update");
      if (!locked) throw new Rollback(notFound().error);
      if (await hasOpenSendApproval(tx, accountId, input.senderId)) {
        throw new Rollback(renameBlocked().error);
      }
      await tx
        .update(senderIdentities)
        .set({ fromName })
        .where(
          and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, input.senderId)),
        );
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "sender.renamed",
        targetType: "sender_identity",
        targetId: input.senderId,
      });
    });
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }
  const sender = await readSender(db, accountId, input.senderId);
  if (!sender) return notFound();
  return { ok: true, changed: true, sender };
}

export type DeleteSenderResult =
  | { ok: true; outcome: "deleted"; senderId: string }
  | { ok: true; outcome: "approval_pending"; senderId: string; approvalId: string }
  | Failure;

const inUse = () =>
  fail(
    "sender_in_use",
    "A broadcast uses this sender, so it cannot be removed. Keep it, or make a new broadcast with another sender first.",
    "id",
  );

async function usedByBroadcast(
  db: Pick<Db, "select">,
  accountId: string,
  senderId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: broadcasts.id })
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.senderId, senderId)))
    .limit(1);
  return row !== undefined;
}

// Removes a sender (D-113). It needs `domains:write`. Deleting data goes through the approval gate
// (CLAUDE.md, rule 2, D-098): the first call saves a request and deletes nothing. After an owner or
// an admin approved it, the same call deletes the sender, once. A sender that a broadcast points at
// is kept (`sender_in_use`). Emails that were sent keep the address they were sent from.
export async function deleteSenderAs(
  db: Db,
  caller: KeyCaller,
  input: { senderId: string },
): Promise<DeleteSenderResult> {
  if (!caller.scopes.includes("domains:write")) return writeScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!SENDER_ID.test(input.senderId)) return notFound();
  const { accountId } = caller;
  const senderId = input.senderId;
  const row = await readSender(db, accountId, senderId);
  if (!row) return notFound();
  // A person is not asked to approve something that cannot happen.
  if (await usedByBroadcast(db, accountId, senderId)) return inUse();
  const actor = actorOf(caller);

  try {
    const used = await db.transaction(async (tx) => {
      const approval = await useApproval(tx, {
        accountId,
        actor,
        kind: "delete_data",
        subjectType: "sender",
        subjectId: senderId,
      });
      if (!approval.ok) return false;
      // Checked again inside the transaction: a broadcast may have been made since. The rollback
      // gives the approval back.
      if (await usedByBroadcast(tx, accountId, senderId)) throw new Rollback(inUse().error);
      const [gone] = await tx
        .delete(senderIdentities)
        .where(and(eq(senderIdentities.accountId, accountId), eq(senderIdentities.id, senderId)))
        .returning({ id: senderIdentities.id });
      if (!gone) throw new Rollback(notFound().error);
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id,
        action: "sender.deleted",
        targetType: "sender_identity",
        targetId: senderId,
      });
      return true;
    });
    if (used) return { ok: true, outcome: "deleted", senderId };
  } catch (error) {
    if (error instanceof Rollback) return { ok: false, error: error.error };
    throw error;
  }

  // A call at the same moment may have removed the sender with the approval just now.
  if (!(await readSender(db, accountId, senderId))) return notFound();

  // A key in the mode `blocked` never asks a person (D-100). The action is refused.
  if (!mayAskApproval(caller)) {
    return fail(
      "approval_required",
      "This action needs a person to approve it, and this API key cannot ask for approval. Ask a person to do it, or use a key that can ask.",
    );
  }

  // The summary names the domain, not the address: a summary never holds an address.
  const [domain] = await db
    .select({ name: domains.name })
    .from(domains)
    .where(and(eq(domains.accountId, accountId), eq(domains.id, row.domainId)));
  const asked = await openApproval(db, {
    accountId,
    actor,
    kind: "delete_data",
    subjectType: "sender",
    subjectId: senderId,
    summary: `Remove the sender "${row.fromName}" on the domain ${domain?.name ?? "unknown"}. Emails already sent are not changed.`,
  });
  if (!asked.ok) return asked;
  return { ok: true, outcome: "approval_pending", senderId, approvalId: asked.approvalId };
}
