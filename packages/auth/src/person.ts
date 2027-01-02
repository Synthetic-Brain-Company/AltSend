import type { PersonCaller, PersonRole } from "@altsend/core";
import { and, asc, type Db, eq, members } from "@altsend/db";
import type { Auth } from "./create-auth.js";
import { ensureWorkspace } from "./workspace.js";

// Who is calling, when a person is (D-139). The cookie of the sign-in is the only proof. The
// workspace and the role come from the `members` table, never from the request.

export type PersonResult =
  | { ok: true; person: PersonCaller; user: { id: string; name: string; email: string } }
  | { ok: false; reason: "not_signed_in" | "invalid_origin" | "account_not_found" };

const ACCOUNT_ID = /^acc_[0-9A-Za-z]{24}$/;

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Reads the person from a request. A call that changes something must come from a trusted web
// address: its `Origin` header must be on the list. A sign-in cookie alone is not enough, so
// another web page cannot make a person's browser change things.
export async function personFromRequest(
  auth: Auth,
  db: Db,
  request: Request,
  trustedOrigins: readonly string[],
): Promise<PersonResult> {
  if (!SAFE_METHODS.has(request.method.toUpperCase())) {
    const origin = request.headers.get("origin");
    if (origin === null || !trustedOrigins.includes(origin)) {
      return { ok: false, reason: "invalid_origin" };
    }
  }
  const found = await auth.api.getSession({ headers: request.headers });
  if (!found) return { ok: false, reason: "not_signed_in" };
  const { id, name, email } = found.user;

  // A person who belongs to more than one account picks one with this header (D-153). It must be
  // an account of theirs. Any other ID, including one that does not exist, gets the same answer.
  const wanted = request.headers.get("x-account-id");
  if (wanted !== null) {
    if (!ACCOUNT_ID.test(wanted)) return { ok: false, reason: "account_not_found" };
    const [chosen] = await db
      .select({ role: members.role })
      .from(members)
      .where(and(eq(members.userId, id), eq(members.accountId, wanted)));
    if (!chosen) return { ok: false, reason: "account_not_found" };
    return {
      ok: true,
      person: { kind: "person", accountId: wanted, userId: id, role: chosen.role },
      user: { id, name, email },
    };
  }

  const [member] = await db
    .select({ accountId: members.accountId, role: members.role })
    .from(members)
    .where(eq(members.userId, id))
    .orderBy(asc(members.createdAt), asc(members.id))
    .limit(1);
  // A sign-up that stopped before its workspace was made is repaired here.
  const accountId = member?.accountId ?? (await ensureWorkspace(db, { id, name })).accountId;
  const role: PersonRole = member?.role ?? "owner";
  return {
    ok: true,
    person: { kind: "person", accountId, userId: id, role },
    user: { id, name, email },
  };
}

// The role of a person in one workspace, or null when they do not belong to it.
export async function roleIn(
  db: Db,
  userId: string,
  accountId: string,
): Promise<PersonRole | null> {
  const [row] = await db
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.userId, userId), eq(members.accountId, accountId)));
  return row?.role ?? null;
}
