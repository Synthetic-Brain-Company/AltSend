import {
  accounts,
  activityLogEntries,
  and,
  createDb,
  eq,
  inArray,
  members,
  user,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { encodeCursor } from "./cursor.js";
import { PERSON_ROLES, type PersonCaller, type PersonRole } from "./person-caller.js";
import { changeMemberRoleAs, listTeamMembersAs, removeMemberAs } from "./team-members.js";

// The team routes (D-149), with a real Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("the team functions", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const accountIds: string[] = [];
  const userIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Team ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  // A person with a place in the account. `caller` is the person as the API hands it to core.
  async function addMember(accountId: string, role: PersonRole) {
    const n = ++counter;
    const [person] = await db
      .insert(user)
      .values({ name: `Example ${role} ${n}`, email: `team-${run}-${n}@example.org` })
      .returning();
    if (!person) throw new Error("Setup failed.");
    userIds.push(person.id);
    const [member] = await db
      .insert(members)
      .values({ accountId, userId: person.id, role })
      .returning();
    if (!member) throw new Error("Setup failed.");
    const caller: PersonCaller = { kind: "person", accountId, userId: person.id, role };
    return {
      memberId: member.id,
      userId: person.id,
      email: person.email,
      name: person.name,
      caller,
    };
  }

  const key = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["account:read", "keys:read"],
  });
  const roleOf = async (memberId: string) =>
    (await db.select().from(members).where(eq(members.id, memberId)))[0]?.role;
  const exists = async (memberId: string) =>
    (await db.select().from(members).where(eq(members.id, memberId))).length === 1;
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const ownersOf = async (accountId: string) =>
    (
      await db
        .select()
        .from(members)
        .where(and(eq(members.accountId, accountId), eq(members.role, "owner")))
    ).length;

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(members).where(eq(members.accountId, id));
    }
    if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds));
    for (const id of accountIds) await db.delete(accounts).where(eq(accounts.id, id));
    await close();
  });

  describe("listTeamMembersAs", () => {
    it.each(["owner", "admin"] as const)("lets an %s list the team", async (role) => {
      const accountId = await makeAccount();
      const me = await addMember(accountId, role);
      const other = await addMember(accountId, "marketer");
      const result = await listTeamMembersAs(db, me.caller, {});
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Not reached.");
      expect(result.nextCursor).toBeNull();
      // Newest first.
      expect(result.members.map((m) => m.id)).toEqual([other.memberId, me.memberId]);
      expect(result.members[0]).toEqual({
        id: other.memberId,
        accountId,
        userId: other.userId,
        name: other.name,
        email: other.email,
        role: "marketer",
        joinedAt: expect.any(Date),
      });
    });

    it.each(["developer", "marketer"] as const)("refuses a %s", async (role) => {
      const accountId = await makeAccount();
      const me = await addMember(accountId, role);
      expect(await listTeamMembersAs(db, me.caller, {})).toMatchObject({
        ok: false,
        error: { code: "missing_role" },
      });
    });

    it("refuses a key, even a key with many scopes", async () => {
      const accountId = await makeAccount();
      await addMember(accountId, "owner");
      expect(await listTeamMembersAs(db, key(accountId), {})).toMatchObject({
        ok: false,
        error: { code: "missing_role" },
      });
    });

    it("lists the people of the account and of no other account", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const inA = await addMember(a, "owner");
      const inB = await addMember(b, "owner");
      const fromA = await listTeamMembersAs(db, inA.caller, {});
      const fromB = await listTeamMembersAs(db, inB.caller, {});
      if (!fromA.ok || !fromB.ok) throw new Error("Not reached.");
      expect(fromA.members.map((m) => m.userId)).toEqual([inA.userId]);
      expect(fromB.members.map((m) => m.userId)).toEqual([inB.userId]);
    });

    it("reads one page at a time, newest first, with no person twice or missing", async () => {
      const accountId = await makeAccount();
      const me = await addMember(accountId, "owner");
      const made = [me];
      for (let i = 0; i < 4; i += 1) made.push(await addMember(accountId, "developer"));
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await listTeamMembersAs(db, me.caller, {
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!page.ok) throw new Error("Not reached.");
        expect(page.members.length).toBeLessThanOrEqual(2);
        seen.push(...page.members.map((m) => m.id));
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor !== undefined && pages < 10);
      expect(pages).toBe(3);
      expect(seen).toEqual(made.map((m) => m.memberId).reverse());
    });

    it("says there is no next page when the last page is exactly full", async () => {
      const accountId = await makeAccount();
      const me = await addMember(accountId, "owner");
      await addMember(accountId, "developer");
      await addMember(accountId, "marketer");
      // Three people, a page of three: nothing is left, so there is no cursor.
      const full = await listTeamMembersAs(db, me.caller, { limit: 3 });
      if (!full.ok) throw new Error("Not reached.");
      expect(full.members).toHaveLength(3);
      expect(full.nextCursor).toBeNull();
      // Three people, a page of two: one is left, so there is a cursor, and it leads to that one.
      const part = await listTeamMembersAs(db, me.caller, { limit: 2 });
      if (!part.ok || part.nextCursor === null) throw new Error("Not reached.");
      const rest = await listTeamMembersAs(db, me.caller, { limit: 2, cursor: part.nextCursor });
      if (!rest.ok) throw new Error("Not reached.");
      expect(rest.members.map((m) => m.id)).toEqual([me.memberId]);
      expect(rest.nextCursor).toBeNull();
    });

    it("does not let a cursor of another account show the people of that account", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const inA = await addMember(a, "owner");
      await addMember(a, "developer");
      const inB = await addMember(b, "owner");
      const first = await listTeamMembersAs(db, inA.caller, { limit: 1 });
      if (!first.ok || first.nextCursor === null) throw new Error("Not reached.");
      const used = await listTeamMembersAs(db, inB.caller, { cursor: first.nextCursor });
      if (!used.ok) throw new Error("Not reached.");
      expect(used.members.every((m) => m.accountId === b)).toBe(true);
    });

    it("refuses a limit that is not allowed and a cursor that is not ours", async () => {
      const accountId = await makeAccount();
      const me = await addMember(accountId, "owner");
      for (const limit of [0, 101, 1.5]) {
        expect(await listTeamMembersAs(db, me.caller, { limit })).toMatchObject({
          ok: false,
          error: { code: "invalid_limit", field: "limit" },
        });
      }
      const wrongKind = encodeCursor("2026-01-01T00:00:00.000000Z", `pau_${"a".repeat(24)}`);
      for (const cursor of ["nonsense", wrongKind]) {
        expect(await listTeamMembersAs(db, me.caller, { cursor })).toMatchObject({
          ok: false,
          error: { code: "invalid_cursor" },
        });
      }
    });

    it("writes nothing to the activity log", async () => {
      const accountId = await makeAccount();
      const me = await addMember(accountId, "owner");
      await listTeamMembersAs(db, me.caller, {});
      expect(await logOf(accountId)).toHaveLength(0);
    });
  });

  describe("changeMemberRoleAs", () => {
    it("lets an owner change a role, and writes one log entry by ID", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const target = await addMember(accountId, "developer");
      const result = await changeMemberRoleAs(db, owner.caller, {
        memberId: target.memberId,
        role: "admin",
      });
      expect(result).toEqual({ ok: true, id: target.memberId, role: "admin", changed: true });
      expect(await roleOf(target.memberId)).toBe("admin");
      const log = await logOf(accountId);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        actorType: "person",
        actorId: owner.userId,
        action: "member.role_changed.admin",
        targetType: "member",
        targetId: target.memberId,
      });
      expect(JSON.stringify(log)).not.toContain("@");
    });

    it("lets an admin change a developer, a marketer and another admin", async () => {
      const accountId = await makeAccount();
      const admin = await addMember(accountId, "admin");
      const developer = await addMember(accountId, "developer");
      const marketer = await addMember(accountId, "marketer");
      const other = await addMember(accountId, "admin");
      for (const [who, role] of [
        [developer, "marketer"],
        [marketer, "developer"],
        [other, "developer"],
      ] as const) {
        const result = await changeMemberRoleAs(db, admin.caller, {
          memberId: who.memberId,
          role,
        });
        expect(result).toMatchObject({ ok: true, role, changed: true });
        expect(await roleOf(who.memberId)).toBe(role);
      }
    });

    it("does not let an admin make anybody an owner, and changes nothing", async () => {
      const accountId = await makeAccount();
      const admin = await addMember(accountId, "admin");
      const target = await addMember(accountId, "developer");
      for (const memberId of [target.memberId, admin.memberId]) {
        expect(
          await changeMemberRoleAs(db, admin.caller, { memberId, role: "owner" }),
        ).toMatchObject({ ok: false, error: { code: "missing_role" } });
      }
      expect(await roleOf(target.memberId)).toBe("developer");
      expect(await roleOf(admin.memberId)).toBe("admin");
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it("does not let an admin change an owner, even when the account has two", async () => {
      const accountId = await makeAccount();
      const admin = await addMember(accountId, "admin");
      const first = await addMember(accountId, "owner");
      await addMember(accountId, "owner");
      expect(
        await changeMemberRoleAs(db, admin.caller, { memberId: first.memberId, role: "developer" }),
      ).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect(await roleOf(first.memberId)).toBe("owner");
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it("lets an owner make another person an owner, and an owner step down when another stays", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const target = await addMember(accountId, "admin");
      expect(
        await changeMemberRoleAs(db, owner.caller, { memberId: target.memberId, role: "owner" }),
      ).toMatchObject({ ok: true, role: "owner", changed: true });
      expect(await ownersOf(accountId)).toBe(2);
      expect(
        await changeMemberRoleAs(db, owner.caller, { memberId: owner.memberId, role: "admin" }),
      ).toMatchObject({ ok: true, role: "admin", changed: true });
      expect(await ownersOf(accountId)).toBe(1);
    });

    it("never takes the last owner away, and changes nothing", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      await addMember(accountId, "admin");
      for (const role of PERSON_ROLES.filter((r) => r !== "owner")) {
        expect(
          await changeMemberRoleAs(db, owner.caller, { memberId: owner.memberId, role }),
        ).toMatchObject({ ok: false, error: { code: "last_owner" } });
      }
      expect(await roleOf(owner.memberId)).toBe("owner");
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it("is safe to call twice: the second call changes nothing and writes nothing", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const target = await addMember(accountId, "developer");
      const input = { memberId: target.memberId, role: "marketer" };
      expect(await changeMemberRoleAs(db, owner.caller, input)).toMatchObject({ changed: true });
      expect(await changeMemberRoleAs(db, owner.caller, input)).toEqual({
        ok: true,
        id: target.memberId,
        role: "marketer",
        changed: false,
      });
      expect(await logOf(accountId)).toHaveLength(1);
    });

    it("says the same for an owner who is already an owner, even the last one", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      expect(
        await changeMemberRoleAs(db, owner.caller, { memberId: owner.memberId, role: "owner" }),
      ).toMatchObject({ ok: true, changed: false });
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it("looks at the shape of the ID before the role", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      // An ID that cannot be ours is refused first, whatever the role is.
      for (const memberId of ["nonsense", `mem_${"a".repeat(23)}`, `usr_${"a".repeat(24)}`]) {
        expect(
          await changeMemberRoleAs(db, owner.caller, { memberId, role: "superuser" }),
        ).toMatchObject({ ok: false, error: { code: "member_not_found", field: "id" } });
      }
      // An ID of the right shape goes on to the role check, and is looked up only after it.
      expect(
        await changeMemberRoleAs(db, owner.caller, {
          memberId: `mem_${"a".repeat(24)}`,
          role: "superuser",
        }),
      ).toMatchObject({ ok: false, error: { code: "invalid_role" } });
    });

    it("refuses a role that is not one of the four, and changes nothing", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const target = await addMember(accountId, "developer");
      for (const role of ["superuser", "Owner", "", " admin", "admin "]) {
        expect(
          await changeMemberRoleAs(db, owner.caller, { memberId: target.memberId, role }),
        ).toMatchObject({ ok: false, error: { code: "invalid_role", field: "role" } });
      }
      expect(await roleOf(target.memberId)).toBe("developer");
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it("gives another account's member the same answer as one that does not exist", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const owner = await addMember(a, "owner");
      const theirs = await addMember(b, "developer");
      const ids = [theirs.memberId, `mem_${"z".repeat(24)}`, "mem_short", "nonsense"];
      const answers = [];
      for (const memberId of ids) {
        answers.push(await changeMemberRoleAs(db, owner.caller, { memberId, role: "admin" }));
      }
      for (const answer of answers) {
        expect(answer).toEqual({
          ok: false,
          error: {
            code: "member_not_found",
            message: "No team member with this ID. Check the ID and try again.",
            field: "id",
          },
        });
      }
      expect(await roleOf(theirs.memberId)).toBe("developer");
      expect(await logOf(a)).toHaveLength(0);
      expect(await logOf(b)).toHaveLength(0);
    });

    it.each(["developer", "marketer"] as const)(
      "refuses a %s before it looks at the ID, so it cannot find out who is in the team",
      async (role) => {
        const accountId = await makeAccount();
        const me = await addMember(accountId, role);
        const target = await addMember(accountId, "developer");
        for (const memberId of [target.memberId, `mem_${"z".repeat(24)}`]) {
          expect(
            await changeMemberRoleAs(db, me.caller, { memberId, role: "admin" }),
          ).toMatchObject({ ok: false, error: { code: "missing_role" } });
        }
        expect(await roleOf(target.memberId)).toBe("developer");
      },
    );

    it("refuses a key, even a key with many scopes", async () => {
      const accountId = await makeAccount();
      await addMember(accountId, "owner");
      const target = await addMember(accountId, "developer");
      expect(
        await changeMemberRoleAs(db, key(accountId), { memberId: target.memberId, role: "admin" }),
      ).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect(await roleOf(target.memberId)).toBe("developer");
    });

    it("lets two owners step down each other at the same moment, and still leaves one owner", async () => {
      // Without a lock, both calls see two owners and both succeed, and the account has none.
      for (let round = 0; round < 15; round += 1) {
        const accountId = await makeAccount();
        const one = await addMember(accountId, "owner");
        const two = await addMember(accountId, "owner");
        const answers = await Promise.all([
          changeMemberRoleAs(db, one.caller, { memberId: two.memberId, role: "developer" }),
          changeMemberRoleAs(db, two.caller, { memberId: one.memberId, role: "developer" }),
        ]);
        expect(answers.filter((a) => a.ok)).toHaveLength(1);
        expect(answers.filter((a) => !a.ok && a.error.code === "last_owner")).toHaveLength(1);
        expect(await ownersOf(accountId)).toBe(1);
        expect(await logOf(accountId)).toHaveLength(1);
      }
    });
  });

  describe("removeMemberAs", () => {
    it("lets an owner remove a person, keeps the sign-in, and writes one log entry by ID", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const target = await addMember(accountId, "developer");
      const result = await removeMemberAs(db, owner.caller, { memberId: target.memberId });
      expect(result).toEqual({ ok: true, id: target.memberId });
      expect(await exists(target.memberId)).toBe(false);
      // The person and their sign-in stay. Only the place in this account goes.
      expect(await db.select().from(user).where(eq(user.id, target.userId))).toHaveLength(1);
      const log = await logOf(accountId);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        actorType: "person",
        actorId: owner.userId,
        action: "member.removed",
        targetType: "member",
        targetId: target.memberId,
      });
      expect(JSON.stringify(log)).not.toContain("@");
    });

    it("lets an admin remove a developer, a marketer and another admin", async () => {
      const accountId = await makeAccount();
      const admin = await addMember(accountId, "admin");
      for (const role of ["developer", "marketer", "admin"] as const) {
        const target = await addMember(accountId, role);
        expect(await removeMemberAs(db, admin.caller, { memberId: target.memberId })).toMatchObject(
          { ok: true },
        );
        expect(await exists(target.memberId)).toBe(false);
      }
    });

    it("does not let an admin remove an owner, and changes nothing", async () => {
      const accountId = await makeAccount();
      const admin = await addMember(accountId, "admin");
      const owner = await addMember(accountId, "owner");
      await addMember(accountId, "owner");
      expect(await removeMemberAs(db, admin.caller, { memberId: owner.memberId })).toMatchObject({
        ok: false,
        error: { code: "missing_role" },
      });
      expect(await exists(owner.memberId)).toBe(true);
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it("lets an owner remove another owner, but never the last one", async () => {
      const accountId = await makeAccount();
      const first = await addMember(accountId, "owner");
      const second = await addMember(accountId, "owner");
      expect(await removeMemberAs(db, first.caller, { memberId: second.memberId })).toMatchObject({
        ok: true,
      });
      expect(await removeMemberAs(db, first.caller, { memberId: first.memberId })).toMatchObject({
        ok: false,
        error: { code: "last_owner" },
      });
      expect(await exists(first.memberId)).toBe(true);
      expect(await ownersOf(accountId)).toBe(1);
      expect(await logOf(accountId)).toHaveLength(1);
    });

    it("lets a person remove themselves when they are not the last owner", async () => {
      const accountId = await makeAccount();
      const admin = await addMember(accountId, "admin");
      await addMember(accountId, "owner");
      expect(await removeMemberAs(db, admin.caller, { memberId: admin.memberId })).toMatchObject({
        ok: true,
      });
      expect(await exists(admin.memberId)).toBe(false);
    });

    it("answers member_not_found the second time, and writes nothing more", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const target = await addMember(accountId, "developer");
      await removeMemberAs(db, owner.caller, { memberId: target.memberId });
      expect(await removeMemberAs(db, owner.caller, { memberId: target.memberId })).toMatchObject({
        ok: false,
        error: { code: "member_not_found" },
      });
      expect(await logOf(accountId)).toHaveLength(1);
    });

    it("gives another account's member the same answer as one that does not exist", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const owner = await addMember(a, "owner");
      const theirs = await addMember(b, "developer");
      for (const memberId of [theirs.memberId, `mem_${"z".repeat(24)}`, "mem_short", "nonsense"]) {
        expect(await removeMemberAs(db, owner.caller, { memberId })).toEqual({
          ok: false,
          error: {
            code: "member_not_found",
            message: "No team member with this ID. Check the ID and try again.",
            field: "id",
          },
        });
      }
      expect(await exists(theirs.memberId)).toBe(true);
      expect(await logOf(a)).toHaveLength(0);
      expect(await logOf(b)).toHaveLength(0);
    });

    it.each(["developer", "marketer"] as const)(
      "refuses a %s before it looks at the ID, and changes nothing",
      async (role) => {
        const accountId = await makeAccount();
        const me = await addMember(accountId, role);
        const target = await addMember(accountId, "developer");
        for (const memberId of [target.memberId, `mem_${"z".repeat(24)}`]) {
          expect(await removeMemberAs(db, me.caller, { memberId })).toMatchObject({
            ok: false,
            error: { code: "missing_role" },
          });
        }
        expect(await exists(target.memberId)).toBe(true);
      },
    );

    it("refuses a key, even a key with many scopes", async () => {
      const accountId = await makeAccount();
      await addMember(accountId, "owner");
      const target = await addMember(accountId, "developer");
      expect(await removeMemberAs(db, key(accountId), { memberId: target.memberId })).toMatchObject(
        { ok: false, error: { code: "missing_role" } },
      );
      expect(await exists(target.memberId)).toBe(true);
    });

    it("lets two owners remove each other at the same moment, and still leaves one owner", async () => {
      for (let round = 0; round < 15; round += 1) {
        const accountId = await makeAccount();
        const one = await addMember(accountId, "owner");
        const two = await addMember(accountId, "owner");
        const answers = await Promise.all([
          removeMemberAs(db, one.caller, { memberId: two.memberId }),
          removeMemberAs(db, two.caller, { memberId: one.memberId }),
        ]);
        expect(answers.filter((a) => a.ok)).toHaveLength(1);
        expect(answers.filter((a) => !a.ok && a.error.code === "last_owner")).toHaveLength(1);
        expect(await ownersOf(accountId)).toBe(1);
      }
    });

    it("lets one owner step down while the other is removed, and still leaves one owner", async () => {
      for (let round = 0; round < 15; round += 1) {
        const accountId = await makeAccount();
        const one = await addMember(accountId, "owner");
        const two = await addMember(accountId, "owner");
        await Promise.all([
          changeMemberRoleAs(db, one.caller, { memberId: two.memberId, role: "admin" }),
          removeMemberAs(db, two.caller, { memberId: one.memberId }),
        ]);
        expect(await ownersOf(accountId)).toBeGreaterThanOrEqual(1);
      }
    });
  });
});
