// A person who is signed in (D-052). Sign-in is not built yet, so nothing makes one of these in
// production. The type is here so that core functions can say who may call them, and so a key and
// a person can never be mixed up. The account comes from the caller and from nowhere else.
//
// Roles are from D-016. An agent key never has a role (CLAUDE.md, Conventions): a key has scopes.
export const PERSON_ROLES = ["owner", "admin", "developer", "marketer"] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

export type PersonCaller = {
  kind: "person";
  accountId: string;
  userId: string;
  role: PersonRole;
};
