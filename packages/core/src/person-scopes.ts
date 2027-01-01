import type { ApiKeyScope, KeyCaller } from "./api-keys.js";
import type { PersonCaller, PersonRole } from "./person-caller.js";

// What a signed-in person may read through the same routes that a key reads (D-141). A person has
// a role and never a scope (CLAUDE.md, Conventions), so this list is the bridge: the role gives a
// set of READ scopes, and the read routes check them as they check the scopes of a key.
//
// Only scopes that end in `:read` are here. A person never gets a write scope from this list, so
// even a mistake in the API cannot let a cookie change something through a key route. A person
// changes things through the routes made for a person (D-139, D-140).
//
// Every role reads everything but a marketer, who does not read the list of keys. This is a
// proposal for Mridu to settle (D-141).
const READ_SCOPES = [
  "emails:read",
  "contacts:read",
  "domains:read",
  "activity:read",
  "keys:read",
  "approvals:read",
  "broadcasts:read",
  "lists:read",
  "usage:read",
  "templates:read",
  "segments:read",
  "account:read",
] as const satisfies readonly ApiKeyScope[];

export const PERSON_READ_SCOPES: Record<PersonRole, readonly ApiKeyScope[]> = {
  owner: READ_SCOPES,
  admin: READ_SCOPES,
  developer: READ_SCOPES,
  marketer: READ_SCOPES.filter((scope) => scope !== "keys:read"),
};

// The caller that a read route sees for a person. It has the read scopes of the role and no more.
// `keyId` holds the user ID, so no real key is ever named. It must be used on routes that only
// read: the scopes cannot pass a write check.
export function readerFor(person: PersonCaller): KeyCaller {
  return {
    kind: "key",
    accountId: person.accountId,
    keyId: person.userId,
    scopes: PERSON_READ_SCOPES[person.role] ?? [],
  };
}
