import { describe, expect, it } from "vitest";
import { API_KEY_SCOPES, actorOf, asPerson, type KeyCaller } from "./api-keys.js";
import { PERSON_ROLES, type PersonCaller } from "./person-caller.js";
import { PERSON_READ_SCOPES, PERSON_WRITE_SCOPES, readerFor, writerFor } from "./person-scopes.js";

const person = (role: PersonCaller["role"]): PersonCaller => ({
  kind: "person",
  accountId: "acc_example",
  userId: "usr_example",
  role,
});

const key: KeyCaller = {
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
};

describe("the write scopes of a role (D-146)", () => {
  it("gives the owner and the admin every scope there is", () => {
    for (const role of ["owner", "admin"] as const) {
      const all = new Set([...PERSON_READ_SCOPES[role], ...PERSON_WRITE_SCOPES[role]]);
      expect([...all].sort(), role).toEqual([...API_KEY_SCOPES].sort());
    }
  });

  it("gives no read scope in the write list, and no write scope in the read list", () => {
    for (const role of PERSON_ROLES) {
      for (const scope of PERSON_WRITE_SCOPES[role]) expect(scope, role).not.toMatch(/:read$/);
      for (const scope of PERSON_READ_SCOPES[role]) expect(scope, role).toMatch(/:read$/);
    }
  });

  it("keeps a developer from consent, deletes and broadcasts, and a marketer from mail, domains and keys", () => {
    const developer = PERSON_WRITE_SCOPES.developer;
    for (const scope of [
      "contacts:subscribe",
      "contacts:delete",
      "broadcasts:write",
      "broadcasts:send",
    ] as const) {
      expect(developer, scope).not.toContain(scope);
    }
    const marketer = PERSON_WRITE_SCOPES.marketer;
    for (const scope of ["emails:send", "domains:write", "keys:write"] as const) {
      expect(marketer, scope).not.toContain(scope);
    }
  });

  it("lets the developer manage keys and domains, and the marketer send broadcasts", () => {
    expect(PERSON_WRITE_SCOPES.developer).toEqual(
      expect.arrayContaining(["emails:send", "domains:write", "keys:write"]),
    );
    expect(PERSON_WRITE_SCOPES.marketer).toEqual(
      expect.arrayContaining(["broadcasts:write", "broadcasts:send", "contacts:subscribe"]),
    );
  });

  it("has only scopes that exist, and none twice", () => {
    for (const role of PERSON_ROLES) {
      const list = PERSON_WRITE_SCOPES[role];
      expect(new Set(list).size, role).toBe(list.length);
      for (const scope of list) expect(API_KEY_SCOPES, role).toContain(scope);
    }
  });
});

describe("writerFor", () => {
  it("makes a caller with the read and write scopes of the role, marked as a person", () => {
    const caller = writerFor(person("marketer"));
    expect(caller).toEqual({
      kind: "key",
      accountId: "acc_example",
      keyId: "usr_example",
      scopes: [...PERSON_READ_SCOPES.marketer, ...PERSON_WRITE_SCOPES.marketer],
      actorType: "person",
    });
  });

  it("gives no approval mode, no daily limit and no expiry: those are the controls of a key", () => {
    for (const role of PERSON_ROLES) {
      const caller = writerFor(person(role));
      expect(caller).not.toHaveProperty("approvalMode");
      expect(caller).not.toHaveProperty("dailyWriteLimit");
      expect(caller).not.toHaveProperty("expiresAt");
    }
  });

  it("gives a role that we do not know no scope at all", () => {
    const caller = writerFor(person("stranger" as PersonCaller["role"]));
    expect(caller.scopes).toEqual([]);
  });

  it("leaves readerFor as it was: it is not marked and has no write scope", () => {
    const reader = readerFor(person("owner"));
    expect(reader).not.toHaveProperty("actorType");
    for (const scope of reader.scopes) expect(scope).toMatch(/:read$/);
  });

  it("uses the account of the person and the user ID as the ID of the caller", () => {
    const caller = writerFor({ ...person("owner"), accountId: "acc_other", userId: "usr_other" });
    expect(caller.accountId).toBe("acc_other");
    expect(caller.keyId).toBe("usr_other");
  });
});

describe("who the activity log names", () => {
  it("names a key as a key", () => {
    expect(actorOf(key)).toEqual({ type: "key", id: "key_example" });
    expect(asPerson(key)).toEqual({});
  });

  it("names a signed-in person as a person, with the user ID", () => {
    const caller = writerFor(person("owner"));
    expect(actorOf(caller)).toEqual({ type: "person", id: "usr_example" });
    expect(asPerson(caller)).toEqual({ actorType: "person" });
  });

  it("lets a row keep its default `key` and be overridden only for a person", () => {
    const row = (caller: KeyCaller) => ({ actorType: "key" as const, ...asPerson(caller) });
    expect(row(key).actorType).toBe("key");
    expect(row(writerFor(person("developer"))).actorType).toBe("person");
  });
});
