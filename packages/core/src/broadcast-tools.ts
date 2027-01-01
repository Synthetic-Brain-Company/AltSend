import {
  activityLogEntries,
  and,
  broadcasts,
  type Db,
  domains,
  eq,
  senderIdentities,
  sql,
} from "@altsend/db";
import { buildRawMime, previewFooter } from "@altsend/email";
import { asPerson, type KeyCaller } from "./api-keys.js";
import {
  type BroadcastRead,
  type BroadcastStatus,
  MAX_BROADCAST_NAME_LENGTH,
  readColumns,
} from "./broadcasts.js";
import { checkWriteLimit } from "./key-control.js";
import { fillWords } from "./personalize.js";
import type { ServiceError } from "./send-transactional.js";

// Two tools for broadcast drafts (D-116): copy one into a new draft, and look at how one will
// read. Neither sends mail, and neither asks for or uses an approval. A copy is a plain draft: it
// needs its own approval before it can send, like any draft (CLAUDE.md, rule 2). A preview only
// reads.

const BROADCAST_ID = /^bct_[0-9A-Za-z]{24}$/;
const IDEMPOTENCY_CONSTRAINT = "broadcasts_account_id_idempotency_key_key";
// The end of the name of a copy.
export const COPY_NAME_SUFFIX = " (copy)";

type Failure = { ok: false; error: ServiceError };

function fail(code: ServiceError["code"], message: string, field?: string): Failure {
  return { ok: false, error: field === undefined ? { code, message } : { code, message, field } };
}

const wordsGone = () =>
  fail(
    "broadcast_words_deleted",
    "The words of this broadcast were deleted after the retention time, so it cannot be copied or previewed. Write a new draft.",
    "id",
  );

const notFound = () =>
  fail("broadcast_not_found", "No broadcast with this ID. Check the ID and try again.", "id");

function uniqueViolation(error: unknown): string | null {
  const cause = (error as { cause?: unknown } | null)?.cause ?? error;
  const pg = cause as { code?: unknown; constraint_name?: unknown } | null;
  return pg?.code === "23505" && typeof pg.constraint_name === "string" ? pg.constraint_name : null;
}

// The name of a copy: the old name and " (copy)", cut so that it still fits the name limit.
export function copyName(name: string): string {
  const room = MAX_BROADCAST_NAME_LENGTH - COPY_NAME_SUFFIX.length;
  return `${name.length > room ? name.slice(0, room).trimEnd() : name}${COPY_NAME_SUFFIX}`;
}

export type DuplicateBroadcastResult =
  // `created` is false when the same Idempotency-Key already made this copy.
  { ok: true; created: boolean; broadcast: BroadcastRead } | Failure;

// Copies a broadcast into a new draft (D-116). It needs `broadcasts:write` and counts as one
// change for the daily limit of the key. The copy has the same sender, subject, text, HTML and list.
// The source can have any status, so a sent broadcast can be made again. The copy is a draft with
// revision 1 and no approval: nothing that was approved before covers it.
export async function duplicateBroadcastAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string; idempotencyKey?: string | undefined },
): Promise<DuplicateBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:write")) {
    return fail(
      "missing_scope",
      "This API key cannot change broadcasts. Use a key with the broadcasts:write scope.",
    );
  }
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();

  const { accountId } = caller;
  const key = input.idempotencyKey;
  const findByKey = async () => {
    if (key === undefined) return undefined;
    const [row] = await db
      .select(readColumns)
      .from(broadcasts)
      .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.idempotencyKey, key)));
    return row;
  };

  const [source] = await db
    .select({
      name: broadcasts.name,
      senderId: broadcasts.senderId,
      subject: broadcasts.subject,
      bodyText: broadcasts.bodyText,
      bodyHtml: broadcasts.bodyHtml,
      listId: broadcasts.listId,
      segmentId: broadcasts.segmentId,
      audienceRule: broadcasts.audienceRule,
      wordsDeleted: sql<boolean>`${broadcasts.wordsDeletedAt} is not null`,
    })
    .from(broadcasts)
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)));
  if (!source) return notFound();
  if (source.wordsDeleted) return wordsGone();

  const earlier = await findByKey();
  if (earlier) return { ok: true, created: false, broadcast: earlier };

  try {
    const made = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(broadcasts)
        .values({
          accountId,
          name: copyName(source.name),
          senderId: source.senderId,
          subject: source.subject,
          bodyText: source.bodyText,
          bodyHtml: source.bodyHtml,
          listId: source.listId,
          segmentId: source.segmentId,
          audienceRule: source.audienceRule,
          ...(key === undefined ? {} : { idempotencyKey: key }),
        })
        .returning(readColumns);
      if (!row) throw new Error("The copy was not saved.");
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: "key",
        ...asPerson(caller),
        actorId: caller.keyId,
        action: "broadcast.duplicated",
        targetType: "broadcast",
        targetId: row.id,
      });
      return row;
    });
    return { ok: true, created: true, broadcast: made };
  } catch (error) {
    // Two calls with the same key at the same moment: the second gets the first copy.
    if (uniqueViolation(error) === IDEMPOTENCY_CONSTRAINT) {
      const existing = await findByKey();
      if (existing) return { ok: true, created: false, broadcast: existing };
    }
    throw error;
  }
}

// A reason why the email could not be built, so a person or an agent can fix it before asking for
// approval. It holds a code, a field and a fixed sentence. Never a word of the email.
// The made-up address of the reader in a preview.
const READER = "reader@example.org";

export type PreviewProblem = { code: string; field: string; message: string };

export type BroadcastPreview = {
  id: string;
  status: BroadcastStatus;
  revision: number;
  from: { name: string; address: string };
  subject: string;
  text: string;
  html: string | null;
  // What every email of the send gets at its end (D-120): a line about why the person gets the
  // email, and the unsubscribe link. The link is shown as a placeholder here, because each email
  // gets its own. `html` is null when the broadcast has no HTML.
  footer: { text: string; html: string | null };
  // False when the domain of the sender is not verified. A send needs it to be.
  senderDomainVerified: boolean;
  // Empty when the email can be built. The real email gets its own unsubscribe link and the two
  // List-Unsubscribe headers when it is sent.
  problems: PreviewProblem[];
};

export type PreviewBroadcastResult = { ok: true; preview: BroadcastPreview } | Failure;

// Shows how a broadcast will read (D-116): who it comes from, the subject, the words, and whether
// the email can be built. It needs `broadcasts:read`. It sends nothing, saves nothing, makes no
// approval and is not written to the activity log (D-054). Any status can be previewed.
export async function previewBroadcastAs(
  db: Db,
  caller: KeyCaller,
  input: { broadcastId: string },
): Promise<PreviewBroadcastResult> {
  if (!caller.scopes.includes("broadcasts:read")) {
    return fail(
      "missing_scope",
      "This API key cannot read broadcasts. Use a key with the broadcasts:read scope.",
    );
  }
  if (!BROADCAST_ID.test(input.broadcastId)) return notFound();
  const { accountId } = caller;
  const [row] = await db
    .select({
      id: broadcasts.id,
      status: broadcasts.status,
      revision: broadcasts.revision,
      subject: broadcasts.subject,
      bodyText: broadcasts.bodyText,
      bodyHtml: broadcasts.bodyHtml,
      fromAddress: senderIdentities.fromEmail,
      fromName: senderIdentities.fromName,
      domainStatus: domains.status,
      wordsDeleted: sql<boolean>`${broadcasts.wordsDeletedAt} is not null`,
    })
    .from(broadcasts)
    .innerJoin(
      senderIdentities,
      and(
        eq(senderIdentities.accountId, broadcasts.accountId),
        eq(senderIdentities.id, broadcasts.senderId),
      ),
    )
    .innerJoin(
      domains,
      and(
        eq(domains.accountId, senderIdentities.accountId),
        eq(domains.id, senderIdentities.domainId),
      ),
    )
    .where(and(eq(broadcasts.accountId, accountId), eq(broadcasts.id, input.broadcastId)));
  if (!row) return notFound();
  if (row.wordsDeleted) return wordsGone();

  // The words as a reader with no details would get them: every placeholder shows its fallback
  // (D-125). Only the address is made up. A real email is filled for the one contact it goes to.
  const words = fillWords(
    { subject: row.subject, bodyText: row.bodyText, bodyHtml: row.bodyHtml },
    { email: READER },
  );

  // The same builder as the real send, with made-up values for what only the send knows. It is
  // asked for the other stream on purpose: the checks of the address, the name, the subject and
  // the body are the same, and no email with a marketing label is built outside the delivery job.
  // The unsubscribe link and its headers are added per email at send time.
  const built = buildRawMime({
    messageId: `msg_${"0".repeat(24)}`,
    stream: "transactional",
    from: row.fromAddress,
    fromName: row.fromName,
    to: READER,
    subject: words.subject,
    text: words.bodyText,
    html: words.bodyHtml ?? undefined,
    date: new Date(0),
  });
  return {
    ok: true,
    preview: {
      id: row.id,
      status: row.status,
      revision: row.revision,
      from: { name: row.fromName, address: row.fromAddress },
      subject: words.subject,
      text: words.bodyText,
      html: words.bodyHtml,
      footer: {
        text: previewFooter().text,
        html: words.bodyHtml === null ? null : previewFooter().html,
      },
      senderDomainVerified: row.domainStatus === "verified",
      problems: built.ok
        ? []
        : [{ code: built.error.code, field: built.error.field, message: built.error.message }],
    },
  };
}
