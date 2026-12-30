import {
  activityLogEntries,
  and,
  apiKeys,
  count,
  type Db,
  eq,
  gte,
  isNull,
  or,
  sql,
} from "@altsend/db";
import {
  API_KEY_SCOPES,
  type ApiKeyScope,
  type CreateApiKeyResult,
  checkKeyControls,
  createApiKey,
  type KeyCaller,
  revokeApiKey,
} from "./api-keys.js";
import type { KeyRead } from "./list-keys.js";
import type { PersonCaller } from "./person-caller.js";
import type { ServiceError } from "./send-transactional.js";

// Key control (D-100): make a key, revoke it, pause it with the kill switch, and set its limits.
//
// - A key can make, revoke and pause keys. It can never resume a paused key, and it can never
//   change the controls of a key. Only a person can: a rogue key must not be able to free itself.
// - A key can give a new key only the scopes that it has itself, never `keys:write`, and never
//   more freedom than it has. So a key cannot make a stronger key than itself.
// - The secret of a new key is shown once, in the answer of the call that made it.

const KEY_ID = /^key_[0-9A-Za-z]{24}$/;
const MANAGER_ROLES: readonly string[] = ["owner", "admin"];

const fail = (code: ServiceError["code"], message: string, field?: string) => ({
  ok: false as const,
  error: field === undefined ? { code, message } : { code, message, field },
});

const needScope = () =>
  fail(
    "missing_scope",
    "This API key cannot change API keys. Use a key with the keys:write scope.",
  );
const notFound = () =>
  fail("key_not_found", "No API key with this ID. Check the ID and try again.", "id");
const needRole = () =>
  fail(
    "missing_role",
    "Only an owner or an admin can do this. Ask one of them, or sign in as one.",
  );

const readColumns = {
  id: apiKeys.id,
  name: apiKeys.name,
  last4: apiKeys.last4,
  scopes: apiKeys.scopes,
  createdAt: apiKeys.createdAt,
  revokedAt: apiKeys.revokedAt,
  pausedAt: apiKeys.pausedAt,
  approvalMode: apiKeys.approvalMode,
  dailyWriteLimit: apiKeys.dailyWriteLimit,
};

type Reader = Pick<Db, "select">;

async function readKey(db: Reader, accountId: string, keyId: string): Promise<KeyRead | undefined> {
  const [row] = await db
    .select(readColumns)
    .from(apiKeys)
    .where(and(eq(apiKeys.accountId, accountId), eq(apiKeys.id, keyId)));
  return row;
}

// The actions that never count against a daily limit: sending mail, and the two ways to make a
// key safer. A key that hit its limit must still be able to stop itself or another key.
const NOT_COUNTED = sql`(action not like 'message.%' and action not in ('api_key.revoked', 'api_key.paused'))`;

// Checks the daily limit of a key (D-100). It counts the changes that this key made today, in UTC,
// from the activity log, and refuses the next one when the count has reached the limit. Gives
// nothing when the key has no limit.
//
// Sending a transactional email is never counted and never stopped here, so a limit cannot hold
// transactional mail (CLAUDE.md, rule 3). The check is soft: two calls at the same moment can
// both pass when the key is one change below the limit.
export async function checkWriteLimit(
  db: Reader,
  caller: KeyCaller,
  now: Date = new Date(),
): Promise<ServiceError | null> {
  const limit = caller.dailyWriteLimit;
  if (limit === undefined || limit === null) return null;
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [row] = await db
    .select({ made: count() })
    .from(activityLogEntries)
    .where(
      and(
        eq(activityLogEntries.accountId, caller.accountId),
        eq(activityLogEntries.actorType, "key"),
        eq(activityLogEntries.actorId, caller.keyId),
        gte(activityLogEntries.createdAt, dayStart),
        NOT_COUNTED,
      ),
    );
  if ((row?.made ?? 0) < limit) return null;
  return {
    code: "key_limit_reached",
    message:
      "This API key reached its limit of changes for today. Try again tomorrow (UTC), or ask a person to raise the limit.",
  };
}

export type CreateKeyAsInput = {
  name: string;
  scopes: readonly string[];
  approvalMode?: string | undefined;
  dailyWriteLimit?: number | null | undefined;
};

// Makes a key for the caller's account (D-100). Needs `keys:write`. The new key can have only the
// scopes of the caller, never `keys:write`, and no more freedom than the caller: a caller that
// cannot ask for approval makes keys that cannot, and a caller with a daily limit makes keys with
// a limit that is not higher. The secret is in the answer once. It is not saved and not logged.
export async function createKeyAs(
  db: Db,
  caller: KeyCaller,
  input: CreateKeyAsInput,
): Promise<CreateApiKeyResult> {
  if (!caller.scopes.includes("keys:write")) return needScope();
  const stopped = await checkWriteLimit(db, caller);
  if (stopped) return { ok: false, error: stopped };

  const asked = [...new Set(input.scopes)];
  const known = asked.filter((scope): scope is ApiKeyScope =>
    (API_KEY_SCOPES as readonly string[]).includes(scope),
  );
  if (known.length === asked.length) {
    if (asked.includes("keys:write")) {
      return fail(
        "invalid_scopes",
        "A key cannot make a key that can make keys. Leave out keys:write. A person can make that key.",
        "scopes",
      );
    }
    const above = asked.filter((scope) => !caller.scopes.includes(scope as ApiKeyScope));
    if (above.length > 0) {
      return fail(
        "invalid_scopes",
        `A key can give only the scopes that it has itself. This key does not have: ${above.join(", ")}.`,
        "scopes",
      );
    }
  }

  const controls = checkKeyControls(input);
  if (!controls.ok) return controls;
  if (caller.approvalMode === "blocked" && controls.approvalMode !== "blocked") {
    return fail(
      "invalid_approval_mode",
      "This key cannot ask for approval, so it can make only keys that cannot ask either. Use the mode blocked.",
      "approvalMode",
    );
  }
  const own = caller.dailyWriteLimit ?? null;
  if (own !== null && (controls.dailyWriteLimit === null || controls.dailyWriteLimit > own)) {
    return fail(
      "invalid_key_limit",
      `This key has a daily limit of ${own}. A key that it makes needs a limit of ${own} or less.`,
      "dailyWriteLimit",
    );
  }

  return createApiKey(db, {
    accountId: caller.accountId,
    actor: { type: "key", id: caller.keyId },
    name: input.name,
    scopes: asked,
    approvalMode: controls.approvalMode,
    dailyWriteLimit: controls.dailyWriteLimit,
  });
}

export type ChangeKeyResult =
  // `changed` is false when the key already was in that state. Nothing was written then.
  { ok: true; changed: boolean; key: KeyRead } | { ok: false; error: ServiceError };

// Revokes a key of the caller's account for good (D-100). Needs `keys:write`. A key can revoke
// itself or any other key of the account. Safe to repeat. Not stopped by the daily limit.
export async function revokeKeyAs(
  db: Db,
  caller: KeyCaller,
  input: { keyId: string },
): Promise<ChangeKeyResult> {
  if (!caller.scopes.includes("keys:write")) return needScope();
  if (!KEY_ID.test(input.keyId)) return notFound();
  const revoked = await revokeApiKey(db, {
    accountId: caller.accountId,
    actor: { type: "key", id: caller.keyId },
    keyId: input.keyId,
  });
  if (!revoked.ok) return notFound();
  const key = await readKey(db, caller.accountId, input.keyId);
  if (!key) return notFound();
  return { ok: true, changed: !revoked.alreadyRevoked, key };
}

// The kill switch (D-100). Pauses a key of the caller's account: from now on every call with it is
// refused with `key_paused`. Needs `keys:write`. A key can pause itself or any other key. Only a
// person can resume it. Safe to repeat. A revoked key stays as it is. Not stopped by the limit.
export async function pauseKeyAs(
  db: Db,
  caller: KeyCaller,
  input: { keyId: string },
): Promise<ChangeKeyResult> {
  if (!caller.scopes.includes("keys:write")) return needScope();
  if (!KEY_ID.test(input.keyId)) return notFound();
  const { accountId } = caller;
  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(apiKeys)
      .set({ pausedAt: new Date() })
      .where(
        and(
          eq(apiKeys.accountId, accountId),
          eq(apiKeys.id, input.keyId),
          isNull(apiKeys.revokedAt),
          isNull(apiKeys.pausedAt),
        ),
      )
      .returning({ id: apiKeys.id });
    if (!row) return false;
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      actorId: caller.keyId,
      action: "api_key.paused",
      targetType: "api_key",
      targetId: input.keyId,
    });
    return true;
  });
  const key = await readKey(db, accountId, input.keyId);
  if (!key) return notFound();
  return { ok: true, changed, key };
}

// Takes a key off pause (D-100). Only an owner or an admin can. A key never can, whatever its
// scopes, so no route calls this. Safe to repeat. A revoked key stays revoked.
export async function resumeKeyAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: { keyId: string },
): Promise<ChangeKeyResult> {
  if (caller.kind !== "person" || !MANAGER_ROLES.includes(caller.role)) return needRole();
  if (!KEY_ID.test(input.keyId)) return notFound();
  const { accountId } = caller;
  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(apiKeys)
      .set({ pausedAt: null })
      .where(
        and(
          eq(apiKeys.accountId, accountId),
          eq(apiKeys.id, input.keyId),
          isNull(apiKeys.revokedAt),
          sql`${apiKeys.pausedAt} is not null`,
        ),
      )
      .returning({ id: apiKeys.id });
    if (!row) return false;
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "person",
      actorId: caller.userId,
      action: "api_key.resumed",
      targetType: "api_key",
      targetId: input.keyId,
    });
    return true;
  });
  const key = await readKey(db, accountId, input.keyId);
  if (!key) return notFound();
  return { ok: true, changed, key };
}

export type UpdateKeyControlsInput = {
  keyId: string;
  approvalMode?: string | undefined;
  // `null` removes the limit. Leave it out to keep it as it is.
  dailyWriteLimit?: number | null | undefined;
};

// Changes the approval mode or the daily limit of a key (D-100). Only an owner or an admin can. A
// key never can, whatever its scopes: a key must not be able to loosen its own limits. Only the
// fields that are given change. Nothing is written, and nothing is logged, when nothing changes.
export async function updateKeyControlsAs(
  db: Db,
  caller: PersonCaller | KeyCaller,
  input: UpdateKeyControlsInput,
): Promise<ChangeKeyResult> {
  if (caller.kind !== "person" || !MANAGER_ROLES.includes(caller.role)) return needRole();
  if (!KEY_ID.test(input.keyId)) return notFound();
  const { accountId } = caller;
  const before = await readKey(db, accountId, input.keyId);
  if (!before) return notFound();

  const checked = checkKeyControls({
    approvalMode: input.approvalMode ?? before.approvalMode,
    dailyWriteLimit:
      input.dailyWriteLimit === undefined ? before.dailyWriteLimit : input.dailyWriteLimit,
  });
  if (!checked.ok) return checked;
  if (
    checked.approvalMode === before.approvalMode &&
    checked.dailyWriteLimit === before.dailyWriteLimit
  ) {
    return { ok: true, changed: false, key: before };
  }
  await db.transaction(async (tx) => {
    await tx
      .update(apiKeys)
      .set({ approvalMode: checked.approvalMode, dailyWriteLimit: checked.dailyWriteLimit })
      .where(and(eq(apiKeys.accountId, accountId), eq(apiKeys.id, input.keyId)));
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "person",
      actorId: caller.userId,
      action: "api_key.controls_changed",
      targetType: "api_key",
      targetId: input.keyId,
    });
  });
  const key = await readKey(db, accountId, input.keyId);
  if (!key) return notFound();
  return { ok: true, changed: true, key };
}

export type RotateKeyInput = {
  keyId: string;
  // When the old key stops working. Leave it out to stop the old key at once.
  oldKeyExpiresAt?: Date | undefined;
};

export type RotateKeyResult =
  | {
      ok: true;
      // The new key, with its secret. Shown once.
      key: Extract<CreateApiKeyResult, { ok: true }>["key"];
      // What happened to the old key: stopped at once, or it stops at this time.
      replaced: { id: string; status: "revoked" | "expiring"; expiresAt: Date | null };
    }
  | { ok: false; error: ServiceError };

// Swaps a key for a new one with the same name, scopes and controls (D-117). Needs `keys:write`.
// The new key follows the rules of `createKeyAs`: a key can give only the scopes that it has, never
// `keys:write`, and no more freedom than itself. So a key that has `keys:write` cannot be rotated
// by a key: a person has to. The old key then stops at once, or at the time that was given, so the
// holder can move to the new key first. Nothing here makes the old key stronger or longer lived: a
// key that already stops earlier keeps the earlier time. The secret of the new key is in the answer
// once. It is not saved and not logged.
export async function rotateKeyAs(
  db: Db,
  caller: KeyCaller,
  input: RotateKeyInput,
): Promise<RotateKeyResult> {
  if (!caller.scopes.includes("keys:write")) return needScope();
  if (!KEY_ID.test(input.keyId)) return notFound();
  const { accountId } = caller;
  const now = new Date();
  const until = input.oldKeyExpiresAt;
  if (until !== undefined && until.getTime() <= now.getTime()) {
    return fail(
      "invalid_key_expiry",
      "The time for the old key to stop must be in the future. Leave it out to stop the old key at once.",
      "oldKeyExpiresAt",
    );
  }
  const [old] = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      scopes: apiKeys.scopes,
      approvalMode: apiKeys.approvalMode,
      dailyWriteLimit: apiKeys.dailyWriteLimit,
      revokedAt: apiKeys.revokedAt,
      expiresAt: apiKeys.expiresAt,
      pausedAt: apiKeys.pausedAt,
    })
    .from(apiKeys)
    .where(and(eq(apiKeys.accountId, accountId), eq(apiKeys.id, input.keyId)));
  if (!old) return notFound();
  if (old.revokedAt !== null || (old.expiresAt !== null && old.expiresAt <= now)) {
    return fail(
      "key_not_active",
      "This key is revoked or has expired, so it cannot be rotated. Make a new key instead.",
      "id",
    );
  }

  // A paused key is on the kill switch. Only a person can resume it. A swap must not give a free
  // copy of it, so it is refused until a person resumes the key or revokes it.
  if (old.pausedAt !== null) {
    return fail(
      "key_not_active",
      "This key is paused, so it cannot be rotated. A person has to resume it or revoke it first.",
      "id",
    );
  }

  // The same checks as for a new key, with the same scopes and controls as the old one.
  const made = await createKeyAs(db, caller, {
    name: old.name,
    scopes: old.scopes.filter((scope) => (API_KEY_SCOPES as readonly string[]).includes(scope)),
    approvalMode: old.approvalMode,
    dailyWriteLimit: old.dailyWriteLimit,
  });
  if (!made.ok) return made;

  // Stop the old key. An earlier stop time stays: the time can only get closer.
  if (until === undefined) {
    const revoked = await revokeApiKey(db, {
      accountId,
      actor: { type: "key", id: caller.keyId },
      keyId: old.id,
    });
    if (!revoked.ok) return revoked;
    return {
      ok: true,
      key: made.key,
      replaced: { id: old.id, status: "revoked", expiresAt: null },
    };
  }
  const stopAt = old.expiresAt !== null && old.expiresAt < until ? old.expiresAt : until;
  await db.transaction(async (tx) => {
    const [changed] = await tx
      .update(apiKeys)
      .set({ expiresAt: stopAt })
      .where(
        and(
          eq(apiKeys.accountId, accountId),
          eq(apiKeys.id, old.id),
          isNull(apiKeys.revokedAt),
          or(
            isNull(apiKeys.expiresAt),
            sql`${apiKeys.expiresAt} > ${now.toISOString()}::timestamptz`,
          ),
        ),
      )
      .returning({ id: apiKeys.id });
    if (!changed) return;
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: "key",
      actorId: caller.keyId,
      action: "api_key.expiry_set",
      targetType: "api_key",
      targetId: old.id,
    });
  });
  return {
    ok: true,
    key: made.key,
    replaced: { id: old.id, status: "expiring", expiresAt: stopAt },
  };
}
