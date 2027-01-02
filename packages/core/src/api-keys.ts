import { accounts, activityLogEntries, and, apiKeys, type Db, eq, isNull } from "@altsend/db";
import type { Actor, ServiceError } from "./send-transactional.js";

// API keys (D-034). A key belongs to one account and has scopes, never a role. The secret is
// shown once, when the key is made. Only its SHA-256 hash is saved, so nobody can read a secret
// back, not even from the database.

// Add a scope here when a route or tool needs one. Never remove or rename one: keys already
// hold them (CLAUDE.md, rule 8).
export const API_KEY_SCOPES = [
  "emails:send",
  "emails:read",
  "contacts:read",
  "domains:read",
  "activity:read",
  "keys:read",
  "contacts:write",
  "contacts:subscribe",
  "approvals:read",
  "domains:write",
  "keys:write",
  "broadcasts:read",
  "broadcasts:write",
  "contacts:delete",
  "lists:read",
  "lists:write",
  "usage:read",
  "broadcasts:send",
  "templates:read",
  "templates:write",
  "segments:read",
  "segments:write",
  "account:read",
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

// Who is calling. The account comes from the key and from nowhere else, so a caller cannot ask
// for another account's data.
export type KeyCaller = {
  kind: "key";
  accountId: string;
  keyId: string;
  scopes: readonly ApiKeyScope[];
  // The controls of the key (D-100). Both are left out in code that has no key controls to
  // give, and then the key has no limit and may ask for approval.
  approvalMode?: ApiKeyApprovalMode;
  dailyWriteLimit?: number | null;
  // The time the key stops working (D-118), or null for a key that does not expire. A key that
  // expires can make only keys that expire no later than it does.
  expiresAt?: Date | null;
  // Set only for a signed-in person who acts through the routes of a key (D-146). It has no effect
  // on what the caller may do: the scopes decide that. It only changes who the activity log and
  // the approval requests name. A real key never has it.
  actorType?: "person";
};

// Who the activity log names for an action of this caller: the key, or the signed-in person whose
// cookie made the call (D-146). `keyId` holds the user ID of a person.
export type CallerActor = { type: "key" | "person"; id: string };
export function actorOf(caller: KeyCaller): CallerActor {
  return { type: caller.actorType ?? "key", id: caller.keyId };
}

// For a row of the activity log that is written with `actorType: "key"` as its default: spread this
// after it and a signed-in person is named as a person (D-146). A real key adds nothing, so the
// default stays `key`.
export function asPerson(caller: KeyCaller): { actorType?: "person" } {
  return caller.actorType === "person" ? { actorType: "person" } : {};
}

// What a key does when its action needs a person to approve it (D-100).
export const API_KEY_APPROVAL_MODES = ["pending_approval", "blocked"] as const;
export type ApiKeyApprovalMode = (typeof API_KEY_APPROVAL_MODES)[number];

// The largest daily limit that a key can have. It only stops a typo, so it is high.
export const MAX_DAILY_WRITE_LIMIT = 1_000_000;

// True when the key may save a request for a person to approve. A key in the mode `blocked`
// never asks: the action is refused (D-100).
export function mayAskApproval(caller: KeyCaller): boolean {
  return caller.approvalMode !== "blocked";
}

// Checks the two controls that a person or a key sets when a key is made. Gives the first
// problem found, or the values to save.
export function checkKeyControls(input: {
  approvalMode?: string | undefined;
  dailyWriteLimit?: number | null | undefined;
}):
  | { ok: true; approvalMode: ApiKeyApprovalMode; dailyWriteLimit: number | null }
  | { ok: false; error: ServiceError } {
  const mode = input.approvalMode ?? "pending_approval";
  if (!(API_KEY_APPROVAL_MODES as readonly string[]).includes(mode)) {
    return fail(
      "invalid_approval_mode",
      `The approval mode must be one of: ${API_KEY_APPROVAL_MODES.join(", ")}.`,
      "approvalMode",
    );
  }
  const limit = input.dailyWriteLimit ?? null;
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > MAX_DAILY_WRITE_LIMIT)) {
    return fail(
      "invalid_key_limit",
      `The daily limit must be a whole number from 1 to ${MAX_DAILY_WRITE_LIMIT}, or null for no limit.`,
      "dailyWriteLimit",
    );
  }
  return { ok: true, approvalMode: mode as ApiKeyApprovalMode, dailyWriteLimit: limit };
}

const SECRET_PREFIX = "sk_";
const SECRET_BYTES = 32;
// 32 random bytes in base64url are 43 characters.
const SECRET_PATTERN = /^sk_[A-Za-z0-9_-]{43}$/;
export const NAME_MAX_LENGTH = 100;

function toBase64Url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateKeySecret(): string {
  return `${SECRET_PREFIX}${toBase64Url(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)))}`;
}

// The secret holds 256 bits of randomness, so a plain SHA-256 is enough. A slow hash would only
// add cost to every request.
export async function hashKeySecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fail(code: ServiceError["code"], message: string, field?: string) {
  return {
    ok: false as const,
    error: field === undefined ? { code, message } : { code, message, field },
  };
}

function isScope(value: string): value is ApiKeyScope {
  return (API_KEY_SCOPES as readonly string[]).includes(value);
}

export type CreateApiKeyInput = {
  accountId: string;
  actor: Actor;
  name: string;
  scopes: readonly string[];
  approvalMode?: string | undefined;
  dailyWriteLimit?: number | null | undefined;
  // The time the key stops working (D-118). Leave it out for a key that does not expire. Core
  // checks that it is in the future before it gets here.
  expiresAt?: Date | undefined;
  // The Idempotency-Key of the call (D-155). A second call with the same value in the same account
  // makes no key and gets `key_already_created`, because the secret cannot be shown again.
  idempotencyKey?: string | undefined;
};

export type CreateApiKeyResult =
  | {
      ok: true;
      key: {
        id: string;
        name: string;
        scopes: ApiKeyScope[];
        last4: string;
        approvalMode: ApiKeyApprovalMode;
        dailyWriteLimit: number | null;
        // The time the key stops working, or null (D-118).
        expiresAt: Date | null;
        // Shown once. It is not saved, and it is never logged.
        secret: string;
      };
    }
  | { ok: false; error: ServiceError };

// Makes a key and logs it, in one transaction. The log names the key by ID. It never holds the
// secret or its hash.
//
// With an `idempotencyKey`, a repeat makes no second key and no second secret. The answer is
// `key_already_created`, with the ID of the first key. The secret is not saved, so it cannot be
// given again. Who may make a key is checked by `createKeyAs` in `key-control.ts`.
export async function createApiKey(db: Db, input: CreateApiKeyInput): Promise<CreateApiKeyResult> {
  const name = input.name.trim();
  if (name.length === 0 || name.length > NAME_MAX_LENGTH) {
    return fail(
      "invalid_key_name",
      `The key name must be 1 to ${NAME_MAX_LENGTH} characters. Fix it and try again.`,
      "name",
    );
  }
  const scopes = [...new Set(input.scopes)];
  if (scopes.length === 0 || !scopes.every(isScope)) {
    return fail(
      "invalid_scopes",
      `Give at least one scope, from this list: ${API_KEY_SCOPES.join(", ")}.`,
      "scopes",
    );
  }

  const controls = checkKeyControls(input);
  if (!controls.ok) return controls;
  const { approvalMode, dailyWriteLimit } = controls;

  const secret = generateKeySecret();
  const keyHash = await hashKeySecret(secret);
  const last4 = secret.slice(-4);
  const { accountId, actor } = input;
  const expiresAt = input.expiresAt ?? null;

  const idempotencyKey = input.idempotencyKey ?? null;
  const made = await db.transaction(async (tx) => {
    if (idempotencyKey !== null) {
      // Calls of one account with a key go one after the other, so two calls at the same moment
      // cannot both pass the check below.
      await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .for("update");
      const [same] = await tx
        .select({ id: apiKeys.id })
        .from(apiKeys)
        .where(and(eq(apiKeys.accountId, accountId), eq(apiKeys.idempotencyKey, idempotencyKey)));
      if (same) return { again: same.id };
    }
    const [row] = await tx
      .insert(apiKeys)
      .values({
        accountId,
        name,
        keyHash,
        last4,
        scopes,
        approvalMode,
        dailyWriteLimit,
        expiresAt,
        idempotencyKey,
      })
      .returning({ id: apiKeys.id });
    if (!row) throw new Error("The key was not saved.");
    await tx.insert(activityLogEntries).values({
      accountId,
      actorType: actor.type,
      actorId: actor.id ?? null,
      action: "api_key.created",
      targetType: "api_key",
      targetId: row.id,
    });
    return { id: row.id };
  });
  if ("again" in made) {
    return fail(
      "key_already_created",
      `A key was already made with this Idempotency-Key. Its ID is ${made.again}. Its secret was shown once and cannot be shown again. Use that key, or make a new key with a new Idempotency-Key.`,
      "Idempotency-Key",
    );
  }
  const id = made.id;
  return {
    ok: true,
    key: { id, name, scopes, last4, approvalMode, dailyWriteLimit, expiresAt, secret },
  };
}

export type AuthenticateResult =
  { ok: true; caller: KeyCaller } | { ok: false; error: ServiceError };

// Finds the key for a secret. A secret that is badly formed, unknown or revoked gets the same
// answer, so a caller cannot tell them apart. A bad format costs no database call.
export async function authenticateApiKey(db: Db, secret: string): Promise<AuthenticateResult> {
  const refused = fail("invalid_key", "The API key is not valid. Check the key and try again.");
  if (!SECRET_PATTERN.test(secret)) return refused;
  const [row] = await db
    .select({
      id: apiKeys.id,
      accountId: apiKeys.accountId,
      scopes: apiKeys.scopes,
      revokedAt: apiKeys.revokedAt,
      expiresAt: apiKeys.expiresAt,
      pausedAt: apiKeys.pausedAt,
      approvalMode: apiKeys.approvalMode,
      dailyWriteLimit: apiKeys.dailyWriteLimit,
    })
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, await hashKeySecret(secret)));
  if (!row || row.revokedAt !== null) return refused;
  // A key that was rotated with a time for the old key to stop (D-117). After that time it is
  // refused on every route. The answer says why, because the person who holds the key has to
  // swap it for the new one.
  if (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now()) {
    return fail(
      "key_expired",
      "This API key has expired. It was replaced when it was rotated. Use the new key.",
    );
  }
  // The kill switch (D-100). A paused key is refused on every route, reads too. Only a person can
  // resume it. The answer is different from "not valid", so the owner of the key can tell why.
  if (row.pausedAt !== null) {
    return fail(
      "key_paused",
      "This API key is paused. A person has to resume it before it can be used again.",
    );
  }
  return {
    ok: true,
    caller: {
      kind: "key",
      accountId: row.accountId,
      keyId: row.id,
      // A scope that this code no longer knows grants nothing.
      scopes: row.scopes.filter(isScope),
      approvalMode: row.approvalMode,
      dailyWriteLimit: row.dailyWriteLimit,
      expiresAt: row.expiresAt,
    },
  };
}

export type RevokeApiKeyResult =
  { ok: true; alreadyRevoked: boolean } | { ok: false; error: ServiceError };

// Stops a key for good. Another account's key is "not found", the same as a key that does not
// exist. Revoking twice is fine and writes one log entry.
//
// Who may revoke is checked by `revokeKeyAs` in `key-control.ts`, which the route calls.
export async function revokeApiKey(
  db: Db,
  input: { accountId: string; actor: Actor; keyId: string },
): Promise<RevokeApiKeyResult> {
  const { accountId, actor, keyId } = input;
  return db.transaction(async (tx) => {
    const [revoked] = await tx
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(apiKeys.accountId, accountId), eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt)),
      )
      .returning({ id: apiKeys.id });
    if (revoked) {
      await tx.insert(activityLogEntries).values({
        accountId,
        actorType: actor.type,
        actorId: actor.id ?? null,
        action: "api_key.revoked",
        targetType: "api_key",
        targetId: keyId,
      });
      return { ok: true as const, alreadyRevoked: false };
    }
    const [existing] = await tx
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.accountId, accountId), eq(apiKeys.id, keyId)));
    if (!existing) return fail("key_not_found", "No API key with this ID. Check the ID.", "keyId");
    return { ok: true as const, alreadyRevoked: true };
  });
}
