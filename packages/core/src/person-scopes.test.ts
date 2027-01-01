import { describe, expect, it } from "vitest";
import { API_KEY_SCOPES } from "./api-keys.js";
import { PERSON_ROLES } from "./person-caller.js";
import { PERSON_READ_SCOPES, readerFor } from "./person-scopes.js";

describe("what a signed-in person may read", () => {
  it("has an entry for every role, and for no other", () => {
    expect(Object.keys(PERSON_READ_SCOPES).sort()).toEqual([...PERSON_ROLES].sort());
  });

  it("gives every role read scopes only, never a scope that writes or sends", () => {
    for (const role of PERSON_ROLES) {
      for (const scope of PERSON_READ_SCOPES[role]) {
        expect(scope, role).toMatch(/:read$/);
        expect(API_KEY_SCOPES).toContain(scope);
      }
    }
  });

  it("gives an owner, an admin and a developer every read scope that a key can have", () => {
    const every = API_KEY_SCOPES.filter((scope) => scope.endsWith(":read")).sort();
    for (const role of ["owner", "admin", "developer"] as const) {
      expect([...PERSON_READ_SCOPES[role]].sort(), role).toEqual(every);
    }
  });

  it("keeps the list of keys from a marketer, and nothing else", () => {
    const every = [...PERSON_READ_SCOPES.owner];
    expect([...PERSON_READ_SCOPES.marketer].sort()).toEqual(
      every.filter((scope) => scope !== "keys:read").sort(),
    );
    expect(PERSON_READ_SCOPES.marketer).not.toContain("keys:read");
  });

  it("makes a reader with the account and the scopes of the role, and the user ID as key ID", () => {
    const reader = readerFor({
      kind: "person",
      accountId: "acc_example",
      userId: "usr_example",
      role: "marketer",
    });
    expect(reader).toEqual({
      kind: "key",
      accountId: "acc_example",
      keyId: "usr_example",
      scopes: PERSON_READ_SCOPES.marketer,
    });
  });

  it("gives a role that is not one of ours no scope at all", () => {
    const reader = readerFor({
      kind: "person",
      accountId: "acc_example",
      userId: "usr_example",
      role: "guest" as never,
    });
    expect(reader.scopes).toEqual([]);
  });
});
