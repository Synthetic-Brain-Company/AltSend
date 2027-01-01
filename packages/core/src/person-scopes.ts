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

// What a signed-in person may change through the same routes that a key changes (D-146). The role
// gives a set of WRITE scopes, and the routes check them as they check the scopes of a key.
//
// Three things stay as they were:
// - The approval gate. A broadcast send, a big import, a delete and a merge still need an approval
//   that a person decides, on the person-only routes (D-098, D-140). A scope never skips it.
// - A key can never get more scopes than the person who makes it has.
// - A person has no daily write limit and no approval mode: those are controls of a key.
//
// This is a proposal for Mridu to settle (D-146). The owner and the admin may do everything. A
// developer builds the connection: sends mail, and manages domains, keys and content, but does not
// record consent, delete contacts or send broadcasts. A marketer works with contacts and content
// and sends broadcasts, but does not send transactional mail or manage domains and keys.
const OWNER_WRITE_SCOPES = [
  "emails:send",
  "contacts:write",
  "contacts:subscribe",
  "contacts:delete",
  "domains:write",
  "keys:write",
  "broadcasts:write",
  "broadcasts:send",
  "lists:write",
  "templates:write",
  "segments:write",
] as const satisfies readonly ApiKeyScope[];

export const PERSON_WRITE_SCOPES: Record<PersonRole, readonly ApiKeyScope[]> = {
  owner: OWNER_WRITE_SCOPES,
  admin: OWNER_WRITE_SCOPES,
  developer: [
    "emails:send",
    "contacts:write",
    "domains:write",
    "keys:write",
    "lists:write",
    "templates:write",
    "segments:write",
  ],
  marketer: [
    "contacts:write",
    "contacts:subscribe",
    "contacts:delete",
    "broadcasts:write",
    "broadcasts:send",
    "lists:write",
    "templates:write",
    "segments:write",
  ],
};

// The caller that a route that changes something sees for a person (D-146). It has the read and
// the write scopes of the role. It is marked as a person, so the activity log and the approval
// requests name the person and not a key. It has no approval mode and no daily limit.
export function writerFor(person: PersonCaller): KeyCaller {
  return {
    kind: "key",
    accountId: person.accountId,
    keyId: person.userId,
    scopes: [
      ...(PERSON_READ_SCOPES[person.role] ?? []),
      ...(PERSON_WRITE_SCOPES[person.role] ?? []),
    ],
    actorType: "person",
  };
}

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
