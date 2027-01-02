import { type Db, inArray, lt, rateLimit, session, verification } from "@altsend/db";
import { deleteFinishedInvites } from "./team-invites.js";

// The clean-up of sign-in rows (D-154). Sign-in leaves rows behind that nothing else removes: old
// sessions, old counts of the rate limit, old links of the email check and of the reset of a
// password, and old team invites. Some of them hold a network address or an email address, so
// they must not stay for ever.
//
// What goes, when `retentionMs` has passed since the row ended:
//   - a session that ran out (its cookie does not work any more),
//   - a rate limit row that was last used that long ago (the longest window is one hour),
//   - a link of the email check or of a reset that ran out,
//   - an invite that was used, ended or ran out.
// A row that is still in use never goes: a session that works, a rate limit row in its window, a
// link that works, an open invite. Nothing else is touched: no person, no account, no member.
export type CleanSignInInput = {
  // How long a row that ended stays, in milliseconds. It comes from a setting.
  retentionMs: number;
  // The most rows of each kind that one run deletes. It comes from a setting.
  batchSize: number;
};

export type CleanSignInSummary = {
  sessions: number;
  rateLimits: number;
  verifications: number;
  invites: number;
};

// Deletes what is described above, at most `batchSize` rows of each kind, the oldest first. A big
// backlog is cleared over many runs and a run stays short. A run twice, or two runs at the same
// moment, is safe: a row that is gone is not there to delete again. The summary holds counts only.
export async function cleanSignIn(
  db: Db,
  deps: { now: () => Date },
  input: CleanSignInInput,
): Promise<CleanSignInSummary> {
  const now = deps.now();
  const cutoff = new Date(now.getTime() - input.retentionMs);

  const oldSessions = db
    .select({ id: session.id })
    .from(session)
    .where(lt(session.expiresAt, cutoff))
    .orderBy(session.expiresAt)
    .limit(input.batchSize);
  const sessions = await db
    .delete(session)
    .where(inArray(session.id, oldSessions))
    .returning({ id: session.id });

  // `lastRequest` is a number of milliseconds since 1970.
  const oldCounts = db
    .select({ id: rateLimit.id })
    .from(rateLimit)
    .where(lt(rateLimit.lastRequest, cutoff.getTime()))
    .orderBy(rateLimit.lastRequest)
    .limit(input.batchSize);
  const rateLimits = await db
    .delete(rateLimit)
    .where(inArray(rateLimit.id, oldCounts))
    .returning({ id: rateLimit.id });

  const oldLinks = db
    .select({ id: verification.id })
    .from(verification)
    .where(lt(verification.expiresAt, cutoff))
    .orderBy(verification.expiresAt)
    .limit(input.batchSize);
  const verifications = await db
    .delete(verification)
    .where(inArray(verification.id, oldLinks))
    .returning({ id: verification.id });

  const invites = await deleteFinishedInvites(db, { before: cutoff, limit: input.batchSize });

  return {
    sessions: sessions.length,
    rateLimits: rateLimits.length,
    verifications: verifications.length,
    invites,
  };
}
