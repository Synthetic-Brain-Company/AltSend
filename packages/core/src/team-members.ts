import { activityLogEntries, and, type Db, desc, eq, members, or, sql, user } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import { PERSON_ROLES, type PersonCaller, type PersonRole } from "./person-caller.js";
import type { ServiceError } from "./send-transactional.js";

// The team routes (D-149). Only a person who is an owner or an admin may use them. A key never
// can, and a developer or a marketer never can. The check is here, in core, so the API, the
// dashboard and the MCP server cannot skip it. The caller type admits a key so that a wrong
// caller gets a plain refusal, not a crash.
//
// The account comes from the caller and from nowhere else. A member of another account gets the
// same `member_not_found` as one that does not exist.
const TEAM_ROLES: readonly string[] = ["owner", "admin"];
const MEMBER_ID = /^mem_[0-9A-Za-z]{24}$/;

const NOT_ALLOWED: ServiceError = {
  code: "missing_role",
  message: "Only an owner or an admin can manage the team. Ask one of them to do it.",
};

const NOT_FOUND: ServiceError = {
  code: "member_not_found",
  message: "No team member with this ID. Check the ID and try again.",
  field: "id",
};

const ONLY_OWNER: ServiceError = {
  code: "missing_role",
  message: "Only an owner can change an owner, or make someone an owner. Ask an owner to do it.",
};

const LAST_OWNER: ServiceError = {
  code: "last_owner",
  message:
    "An account must keep at least one owner. Make another person an owner first, then try again.",
};

// What a person with a team role may see about one member. The address is shown to the owners and
// the admins of the same account only. It never goes in a log.
export type MemberRead = {
  id: string;
  accountId: string;
  userId: string;
  name: string;
  email: string;
  role: PersonRole;
  joinedAt: Date;
};

export type ListTeamMembersInput = { limit?: number; cursor?: string };

export type ListTeamMembersResult =
  | { ok: true; members: MemberRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

// Lists the members of the caller's account, newest first, one page at a time. Reading is not
// written to the activity log (D-054).
export async function listTeamMembersAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: ListTeamMembersInput,
): Promise<ListTeamMembersResult> {
  if (caller.kind !== "person" || !TEAM_ROLES.includes(caller.role)) {
    return { ok: false, error: NOT_ALLOWED };
  }
  const request = readPage(input, MEMBER_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({
      id: members.id,
      accountId: members.accountId,
      userId: members.userId,
      name: user.name,
      email: user.email,
      role: members.role,
      joinedAt: members.createdAt,
      joinedAtText: timeText(members.createdAt),
    })
    .from(members)
    .innerJoin(user, eq(user.id, members.userId))
    .where(
      and(
        eq(members.accountId, caller.accountId),
        after === null
          ? undefined
          : sql`(${members.createdAt}, ${members.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    // The ID only breaks a tie between two members made in the same microsecond. It is never used
    // as an order by itself.
    .orderBy(desc(members.createdAt), desc(members.id))
    // One more than a page, to learn if there is a next page.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.joinedAtText, last.id) : null;
  return {
    ok: true,
    members: page.map(({ joinedAtText: _time, ...member }) => member),
    nextCursor,
  };
}

export type ChangeMemberRoleResult =
  // `changed` is false when the member had this role already, for example when the same request is
  // sent twice. Nothing is written then.
  { ok: true; id: string; role: PersonRole; changed: boolean } | { ok: false; error: ServiceError };

// What the two write functions look at, found and locked in one statement: every owner of the
// account, and the member named. The rows come in ID order, so two calls at the same time lock
// them in the same order and cannot wait for each other for ever.
async function lockOwnersAnd(tx: Pick<Db, "select">, accountId: string, memberId: string) {
  return tx
    .select({ id: members.id, userId: members.userId, role: members.role })
    .from(members)
    .where(
      and(
        eq(members.accountId, accountId),
        or(eq(members.role, "owner"), eq(members.id, memberId)),
      ),
    )
    .orderBy(members.id)
    .for("update");
}

// Changes the role of one member of the caller's account (D-149). Three rules keep the account
// safe:
//
// 1. Only an owner or an admin may call it. An admin may not change an owner and may not make
//    anybody an owner. Only an owner may.
// 2. The account always keeps at least one owner. The last owner cannot be made anything else.
//    The check and the change run in one transaction with the owners locked, so two calls at the
//    same time cannot both take the last owner away.
// 3. Another account's member, and an ID that does not exist, get the same `member_not_found`.
//    The role of the caller is checked before the ID, so a developer or a marketer cannot find
//    out who is in the team.
//
// Safe to call twice: the second call finds the role already set, writes nothing and says
// `changed: false`. The log names the member by ID and the new role, never an address.
export async function changeMemberRoleAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: { memberId: string; role: string },
): Promise<ChangeMemberRoleResult> {
  if (caller.kind !== "person" || !TEAM_ROLES.includes(caller.role)) {
    return { ok: false, error: NOT_ALLOWED };
  }
  if (!MEMBER_ID.test(input.memberId)) return { ok: false, error: NOT_FOUND };
  const role = PERSON_ROLES.find((known) => known === input.role);
  if (role === undefined) {
    return {
      ok: false,
      error: {
        code: "invalid_role",
        message: `The role must be one of: ${PERSON_ROLES.join(", ")}. Change it and try again.`,
        field: "role",
      },
    };
  }
  const { accountId, userId, role: callerRole } = caller;

  return db.transaction(async (tx): Promise<ChangeMemberRoleResult> => {
    const rows = await lockOwnersAnd(tx, accountId, input.memberId);
    const target = rows.find((row) => row.id === input.memberId);
    if (target === undefined) return { ok: false, error: NOT_FOUND };

    // The target is found first, so another account's member and a missing one look the same.
    if (callerRole !== "owner" && (target.role === "owner" || role === "owner")) {
      return { ok: false, error: ONLY_OWNER };
    }
    if (target.role === role) return { ok: true, id: target.id, role, changed: false };
    const owners = rows.filter((row) => row.role === "owner").length;
    if (target.role === "owner" && owners <= 1) return { ok: false, error: LAST_OWNER };

    await tx.update(members).set({ role }).where(eq(members.id, target.id));
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "person",
      actorId: userId,
      action: `member.role_changed.${role}`,
      targetType: "member",
      targetId: target.id,
    });
    return { ok: true, id: target.id, role, changed: true };
  });
}

export type RemoveMemberResult = { ok: true; id: string } | { ok: false; error: ServiceError };

// Takes one member out of the caller's account (D-149). The person and their sign-in stay: only
// the place in this account goes, so they cannot open this account any more. The same three rules
// as `changeMemberRoleAs` hold: an admin may not remove an owner, the last owner cannot be
// removed, and another account's member gets `member_not_found`.
//
// A person may remove themselves, unless they are the last owner. Removing is a person's own
// action, so it does not wait for another approval (D-149). It is written to the activity log by
// ID only.
//
// Calling it a second time gets `member_not_found`, because the member is gone. Nothing is
// written then. The keys that the person made stay with the account. An owner or an admin may
// stop them on the key routes.
export async function removeMemberAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: { memberId: string },
): Promise<RemoveMemberResult> {
  if (caller.kind !== "person" || !TEAM_ROLES.includes(caller.role)) {
    return { ok: false, error: NOT_ALLOWED };
  }
  if (!MEMBER_ID.test(input.memberId)) return { ok: false, error: NOT_FOUND };
  const { accountId, userId, role: callerRole } = caller;

  return db.transaction(async (tx): Promise<RemoveMemberResult> => {
    const rows = await lockOwnersAnd(tx, accountId, input.memberId);
    const target = rows.find((row) => row.id === input.memberId);
    if (target === undefined) return { ok: false, error: NOT_FOUND };

    if (callerRole !== "owner" && target.role === "owner") {
      return { ok: false, error: ONLY_OWNER };
    }
    const owners = rows.filter((row) => row.role === "owner").length;
    if (target.role === "owner" && owners <= 1) return { ok: false, error: LAST_OWNER };

    await tx.delete(members).where(eq(members.id, target.id));
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "person",
      actorId: userId,
      action: "member.removed",
      targetType: "member",
      targetId: target.id,
    });
    return { ok: true, id: target.id };
  });
}
