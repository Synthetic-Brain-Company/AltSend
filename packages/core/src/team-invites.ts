import {
  accounts,
  activityLogEntries,
  and,
  type Db,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  memberInvites,
  members,
  sql,
  user,
} from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import { hashKeySecret } from "./api-keys.js";
import { encodeCursor, readPage, timeText } from "./cursor.js";
import { normalizeEmail } from "./email.js";
import { PERSON_ROLES, type PersonCaller, type PersonRole } from "./person-caller.js";
import type { ServiceError } from "./send-transactional.js";

// Team invites (D-153). An owner or an admin invites a person by email address. The person gets a
// link with a token, signs in (or signs up) with the same address, and accepts. Then they are a
// member of the account with the role of the invite.
//
// The checks are here, in core, so the API, the dashboard and the MCP server cannot skip them. An
// agent key never invites: these functions take a person only, and a key gets a plain refusal.
//
// The token is shown once, to the door that sends the email. Only its SHA-256 hash is saved. The
// address is saved so that the person must use the same one. It never goes in a log, and the log
// names an invite by ID.

// An invite never makes an owner. An owner is made by a change of role, and only by an owner.
export const INVITE_ROLES: readonly PersonRole[] = PERSON_ROLES.filter((role) => role !== "owner");

// An invite works for 7 days.
export const INVITE_VALID_MS = 7 * 24 * 60 * 60 * 1000;

const TEAM_ROLES: readonly string[] = ["owner", "admin"];
const INVITE_ID = /^inv_[0-9A-Za-z]{24}$/;
// The token is 43 characters from 32 random bytes. The limit keeps a huge text out of the hash.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,100}$/;

const NOT_ALLOWED: ServiceError = {
  code: "missing_role",
  message: "Only an owner or an admin can manage invites. Ask one of them to do it.",
};

const NOT_FOUND: ServiceError = {
  code: "invite_not_found",
  message: "No invite with this ID. Check the ID and try again.",
  field: "id",
};

// One answer for a token that is wrong, old, used, revoked, or for another address. The person
// learns nothing about which it was, so a stolen token or a guess tells no more.
const DOES_NOT_WORK: ServiceError = {
  code: "invite_not_found",
  message:
    "This invite does not work. It may be old, used, or for another email address. Ask for a new one.",
  field: "token",
};

export type InviteStatus = "pending" | "accepted" | "expired" | "revoked";

export type InviteRead = {
  id: string;
  email: string;
  role: PersonRole;
  status: InviteStatus;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
};

type InviteRow = {
  id: string;
  email: string;
  role: PersonRole;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
};

function statusOf(row: InviteRow, now: Date): InviteStatus {
  if (row.acceptedAt !== null) return "accepted";
  if (row.revokedAt !== null) return "revoked";
  return row.expiresAt.getTime() <= now.getTime() ? "expired" : "pending";
}

function read(row: InviteRow, now: Date): InviteRead {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: statusOf(row, now),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
  };
}

const COLUMNS = {
  id: memberInvites.id,
  email: memberInvites.email,
  role: memberInvites.role,
  createdAt: memberInvites.createdAt,
  expiresAt: memberInvites.expiresAt,
  acceptedAt: memberInvites.acceptedAt,
  revokedAt: memberInvites.revokedAt,
};

// 32 random bytes as 43 characters of letters, digits, `-` and `_`.
export function makeInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export type InviteMemberInput = {
  email: string;
  role: string;
  // The same key in the same account is the same invite: the second call sends no second email.
  idempotencyKey?: string | undefined;
};

export type InviteMemberOptions = {
  // The most invites one account may make in 24 hours, revoked ones included (a setting).
  perDay: number;
  now?: Date;
  makeToken?: () => string;
};

export type InviteMemberResult =
  // `token` is set only when this call made the invite. The door puts it in the email and nowhere
  // else. It is null for a repeat of the same request.
  | { ok: true; invite: InviteRead; token: string | null; duplicate: boolean }
  | { ok: false; error: ServiceError };

// Makes an invite and gives the token once. Rules:
//
// 1. Only a person who is an owner or an admin. A key never.
// 2. The role is admin, developer or marketer. Never owner.
// 3. A person who is a member of the account already cannot be invited: `already_member`.
// 4. One open invite for one address. A new invite ends the old one, so "send again" works and the
//    old link stops.
// 5. A daily limit, so our own domain cannot be used to send many emails to strangers.
//
// It runs in one transaction with the account locked, so two calls at the same time cannot make
// two open invites for one address.
export async function inviteMemberAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: InviteMemberInput,
  options: InviteMemberOptions,
): Promise<InviteMemberResult> {
  if (caller.kind !== "person" || !TEAM_ROLES.includes(caller.role)) {
    return { ok: false, error: NOT_ALLOWED };
  }
  const email = normalizeEmail(input.email);
  if (email === null) {
    return {
      ok: false,
      error: {
        code: "invalid_email",
        message: "That is not an email address. Check it and try again.",
        field: "email",
      },
    };
  }
  const role = INVITE_ROLES.find((known) => known === input.role);
  if (role === undefined) {
    return {
      ok: false,
      error: {
        code: "invalid_role",
        message: `The role of an invite must be one of: ${INVITE_ROLES.join(", ")}. To make an owner, invite the person as an admin, then ask an owner to change the role.`,
        field: "role",
      },
    };
  }
  const { accountId, userId } = caller;
  const now = options.now ?? new Date();
  const token = (options.makeToken ?? makeInviteToken)();
  const tokenHash = await hashKeySecret(token);
  const key = input.idempotencyKey;

  return db.transaction(async (tx): Promise<InviteMemberResult> => {
    // Invites of one account go one after the other.
    await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .for("update");

    if (key !== undefined) {
      const [same] = await tx
        .select(COLUMNS)
        .from(memberInvites)
        .where(and(eq(memberInvites.accountId, accountId), eq(memberInvites.idempotencyKey, key)));
      if (same) return { ok: true, invite: read(same, now), token: null, duplicate: true };
    }

    const [member] = await tx
      .select({ id: members.id })
      .from(members)
      .innerJoin(user, eq(user.id, members.userId))
      .where(and(eq(members.accountId, accountId), eq(user.email, email)));
    if (member) {
      return {
        ok: false,
        error: {
          code: "already_member",
          message: "This person is in your account already. Change their role on the team page.",
          field: "email",
        },
      };
    }

    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [made] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(memberInvites)
      .where(and(eq(memberInvites.accountId, accountId), gte(memberInvites.createdAt, since)));
    if ((made?.total ?? 0) >= options.perDay) {
      return {
        ok: false,
        error: {
          code: "too_many_invites",
          message: "Your account has made too many invites today. Try again tomorrow.",
        },
      };
    }

    // The older open invite for this address ends, and its link stops working.
    await tx
      .update(memberInvites)
      .set({ revokedAt: now })
      .where(
        and(
          eq(memberInvites.accountId, accountId),
          eq(memberInvites.email, email),
          isNull(memberInvites.acceptedAt),
          isNull(memberInvites.revokedAt),
        ),
      );

    const [row] = await tx
      .insert(memberInvites)
      .values({
        accountId,
        email,
        role,
        tokenHash,
        invitedBy: userId,
        idempotencyKey: key ?? null,
        createdAt: now,
        expiresAt: new Date(now.getTime() + INVITE_VALID_MS),
      })
      .returning(COLUMNS);
    if (!row) throw new Error("The invite was not saved.");
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "person",
      actorId: userId,
      action: `invite.created.${role}`,
      targetType: "invite",
      targetId: row.id,
    });
    return { ok: true, invite: read(row, now), token, duplicate: false };
  });
}

export type ListInvitesInput = { limit?: number; cursor?: string };

export type ListInvitesResult =
  | { ok: true; invites: InviteRead[]; nextCursor: string | null }
  | { ok: false; error: ServiceError };

// Lists the invites of the caller's account, newest first, one page at a time. Reading is not
// written to the activity log (D-054).
export async function listInvitesAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: ListInvitesInput,
  now: Date = new Date(),
): Promise<ListInvitesResult> {
  if (caller.kind !== "person" || !TEAM_ROLES.includes(caller.role)) {
    return { ok: false, error: NOT_ALLOWED };
  }
  const request = readPage(input, INVITE_ID);
  if (!request.ok) return request;
  const { limit, after } = request;

  const rows = await db
    .select({ ...COLUMNS, createdAtText: timeText(memberInvites.createdAt) })
    .from(memberInvites)
    .where(
      and(
        eq(memberInvites.accountId, caller.accountId),
        after === null
          ? undefined
          : sql`(${memberInvites.createdAt}, ${memberInvites.id}) < (${after.time}::timestamptz, ${after.id})`,
      ),
    )
    .orderBy(desc(memberInvites.createdAt), desc(memberInvites.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last !== undefined ? encodeCursor(last.createdAtText, last.id) : null;
  return {
    ok: true,
    invites: page.map(({ createdAtText: _time, ...row }) => read(row, now)),
    nextCursor,
  };
}

export type RevokeInviteResult =
  // `changed` is false when the invite was revoked already. Nothing is written then.
  { ok: true; id: string; changed: boolean } | { ok: false; error: ServiceError };

// Ends an invite, so its link stops working. An invite that was accepted cannot be revoked: the
// person is a member now, and a member is taken out on the team routes. Another account's invite
// gets the same `invite_not_found` as one that does not exist.
export async function revokeInviteAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: { inviteId: string },
  now: Date = new Date(),
): Promise<RevokeInviteResult> {
  if (caller.kind !== "person" || !TEAM_ROLES.includes(caller.role)) {
    return { ok: false, error: NOT_ALLOWED };
  }
  if (!INVITE_ID.test(input.inviteId)) return { ok: false, error: NOT_FOUND };
  const { accountId, userId } = caller;

  return db.transaction(async (tx): Promise<RevokeInviteResult> => {
    const [row] = await tx
      .select({
        id: memberInvites.id,
        acceptedAt: memberInvites.acceptedAt,
        revokedAt: memberInvites.revokedAt,
      })
      .from(memberInvites)
      .where(and(eq(memberInvites.id, input.inviteId), eq(memberInvites.accountId, accountId)))
      .for("update");
    if (!row) return { ok: false, error: NOT_FOUND };
    if (row.acceptedAt !== null) {
      return {
        ok: false,
        error: {
          code: "invite_already_used",
          message: "This person has joined already. Take them out of the team on the team page.",
        },
      };
    }
    if (row.revokedAt !== null) return { ok: true, id: row.id, changed: false };
    await tx.update(memberInvites).set({ revokedAt: now }).where(eq(memberInvites.id, row.id));
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "person",
      actorId: userId,
      action: "invite.revoked",
      targetType: "invite",
      targetId: row.id,
    });
    return { ok: true, id: row.id, changed: true };
  });
}

export type AcceptInviteResult =
  // `joined` is false when the person was a member already.
  | { ok: true; accountId: string; role: PersonRole; joined: boolean }
  | { ok: false; error: ServiceError };

// A signed-in person accepts an invite with the token from the email. Three things must be true:
// the token is the one that was made, it is open and not old, and the person signed in with the
// address that was invited. Any other case gets one plain answer (see `DOES_NOT_WORK`).
//
// The person keeps the workspace they had. They now belong to one more, and they pick it with the
// `X-Account-Id` header (D-153). Any role may accept: the role of the invite is for the new account.
export async function acceptInviteAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: { token: string },
  now: Date = new Date(),
): Promise<AcceptInviteResult> {
  if (caller.kind !== "person") return { ok: false, error: DOES_NOT_WORK };
  if (!TOKEN_SHAPE.test(input.token)) return { ok: false, error: DOES_NOT_WORK };
  const tokenHash = await hashKeySecret(input.token);
  const { userId } = caller;

  return db.transaction(async (tx): Promise<AcceptInviteResult> => {
    const [invite] = await tx
      .select({
        id: memberInvites.id,
        accountId: memberInvites.accountId,
        email: memberInvites.email,
        role: memberInvites.role,
        expiresAt: memberInvites.expiresAt,
        acceptedAt: memberInvites.acceptedAt,
        revokedAt: memberInvites.revokedAt,
      })
      .from(memberInvites)
      .where(eq(memberInvites.tokenHash, tokenHash))
      .for("update");
    if (
      !invite ||
      invite.acceptedAt !== null ||
      invite.revokedAt !== null ||
      invite.expiresAt.getTime() <= now.getTime()
    ) {
      return { ok: false, error: DOES_NOT_WORK };
    }
    const [person] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId));
    if (!person || normalizeEmail(person.email) !== invite.email) {
      return { ok: false, error: DOES_NOT_WORK };
    }

    const [existing] = await tx
      .select({ id: members.id, role: members.role })
      .from(members)
      .where(and(eq(members.accountId, invite.accountId), eq(members.userId, userId)));
    await tx
      .update(memberInvites)
      .set({ acceptedAt: now, acceptedBy: userId })
      .where(eq(memberInvites.id, invite.id));
    if (existing) {
      return { ok: true, accountId: invite.accountId, role: existing.role, joined: false };
    }
    const [member] = await tx
      .insert(members)
      .values({ accountId: invite.accountId, userId, role: invite.role })
      .returning({ id: members.id });
    if (!member) throw new Error("The member was not saved.");
    await tx.insert(activityLogEntries).values({
      accountId: invite.accountId,
      actorType: "person",
      actorId: userId,
      action: `member.joined.${invite.role}`,
      targetType: "member",
      targetId: member.id,
    });
    return { ok: true, accountId: invite.accountId, role: invite.role, joined: true };
  });
}

export type MyAccount = { id: string; name: string; role: PersonRole };

// Every account that a person belongs to, oldest place first (D-153). The first one is the one
// that a call uses when no `X-Account-Id` header is sent. A read, so it is not logged.
export async function listMyAccounts(db: Db, userId: string): Promise<MyAccount[]> {
  return db
    .select({ id: accounts.id, name: accounts.name, role: members.role })
    .from(members)
    .innerJoin(accounts, eq(accounts.id, members.accountId))
    .where(eq(members.userId, userId))
    .orderBy(members.createdAt, members.id);
}

// Deletes invites that finished before `before`: used, ended or run out (D-154). An invite holds an
// email address, so it must not stay for ever. An open invite that still works is never deleted,
// because its end is in the future. At most `limit` rows, the oldest first. Returns how many. This
// is the system's clean-up, so it does not write to the activity log: the log keeps the entry of
// the invite by ID. It is in this file so that every write to the invite table stays in one file.
export async function deleteFinishedInvites(
  db: Db,
  input: { before: Date; limit: number },
): Promise<number> {
  const finishedAt = sql`coalesce(${memberInvites.acceptedAt}, ${memberInvites.revokedAt}, ${memberInvites.expiresAt})`;
  const old = db
    .select({ id: memberInvites.id })
    .from(memberInvites)
    .where(sql`${finishedAt} < ${input.before.toISOString()}::timestamptz`)
    .orderBy(finishedAt)
    .limit(input.limit);
  const gone = await db
    .delete(memberInvites)
    .where(inArray(memberInvites.id, old))
    .returning({ id: memberInvites.id });
  return gone.length;
}
