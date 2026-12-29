import { activityLogEntries, and, apiKeys, type Db, eq, isNull } from "@altsend/db";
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
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

// Who is calling. The account comes from the key and from nowhere else, so a caller cannot ask
// for another account's data.
export type KeyCaller = {
  kind: "key";
  accountId: string;
  keyId: string;
  scopes: readonly ApiKeyScope[];
};

const SECRET_PREFIX = "sk_";
const SECRET_BYTES = 32;
// 32 random bytes in base64url are 43 characters.
const SECRET_PATTERN = /^sk_[A-Za-z0-9_-]{43}$/;
const NAME_MAX_LENGTH = 100;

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
};

export type CreateApiKeyResult =
  | {
      ok: true;
      key: {
        id: string;
        name: string;
        scopes: ApiKeyScope[];
        last4: string;
        // Shown once. It is not saved, and it is never logged.
        secret: string;
      };
    }
  | { ok: false; error: ServiceError };

// Makes a key and logs it, in one transaction. The log names the key by ID. It never holds the
// secret or its hash.
//
// Not done here yet: who may make a key (roles arrive with auth). No route calls this yet.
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

  const secret = generateKeySecret();
  const keyHash = await hashKeySecret(secret);
  const last4 = secret.slice(-4);
  const { accountId, actor } = input;

  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(apiKeys)
      .values({ accountId, name, keyHash, last4, scopes })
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
    return row.id;
  });
  return { ok: true, key: { id, name, scopes, last4, secret } };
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
    })
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, await hashKeySecret(secret)));
  if (!row || row.revokedAt !== null) return refused;
  return {
    ok: true,
    caller: {
      kind: "key",
      accountId: row.accountId,
      keyId: row.id,
      // A scope that this code no longer knows grants nothing.
      scopes: row.scopes.filter(isScope),
    },
  };
}

export type RevokeApiKeyResult =
  { ok: true; alreadyRevoked: boolean } | { ok: false; error: ServiceError };

// Stops a key for good. Another account's key is "not found", the same as a key that does not
// exist. Revoking twice is fine and writes one log entry.
//
// Not done here yet: who may revoke (roles arrive with auth). No route calls this yet.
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
