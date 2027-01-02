import {
  accounts,
  activityLogEntries,
  and,
  createDb,
  eq,
  inArray,
  memberInvites,
  members,
  user,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { hashKeySecret } from "./api-keys.js";
import { PERSON_ROLES, type PersonCaller, type PersonRole } from "./person-caller.js";
import {
  acceptInviteAs,
  INVITE_ROLES,
  INVITE_VALID_MS,
  inviteMemberAs,
  listInvitesAs,
  listMyAccounts,
  makeInviteToken,
  revokeInviteAs,
} from "./team-invites.js";

// Team invites (D-153), with a real Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("team invites", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const accountIds: string[] = [];
  const userIds: string[] = [];
  let counter = 0;
  const OPTIONS = { perDay: 20 };

  async function makeAccount() {
    const [made] = await db
      .insert(accounts)
      .values({ name: `Example Invites ${++counter}` })
      .returning();
    if (!made) throw new Error("Setup failed.");
    accountIds.push(made.id);
    return made.id;
  }

  async function makePerson(label: string) {
    const n = ++counter;
    const [person] = await db
      .insert(user)
      .values({ name: `Example ${label} ${n}`, email: `invite-${run}-${n}@example.org` })
      .returning();
    if (!person) throw new Error("Setup failed.");
    userIds.push(person.id);
    return person;
  }

  // A person with a place in the account, as the API hands it to core.
  async function addMember(accountId: string, role: PersonRole) {
    const person = await makePerson(role);
    await db.insert(members).values({ accountId, userId: person.id, role });
    const caller: PersonCaller = { kind: "person", accountId, userId: person.id, role };
    return { caller, email: person.email, userId: person.id };
  }

  // A person with their own workspace, who is not in the account that invites.
  async function outsider() {
    const own = await makeAccount();
    return addMember(own, "owner");
  }

  const key = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: ["account:read", "keys:read"],
  });
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const invitesOf = (accountId: string) =>
    db.select().from(memberInvites).where(eq(memberInvites.accountId, accountId));

  async function invite(
    caller: PersonCaller,
    email: string,
    role = "developer",
    extra: { idempotencyKey?: string; now?: Date; perDay?: number } = {},
  ) {
    const made = await inviteMemberAs(
      db,
      caller,
      { email, role, ...(extra.idempotencyKey ? { idempotencyKey: extra.idempotencyKey } : {}) },
      { perDay: extra.perDay ?? OPTIONS.perDay, ...(extra.now ? { now: extra.now } : {}) },
    );
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    if (made.token === null) throw new Error("Setup failed: no token.");
    return { ...made, token: made.token };
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(memberInvites).where(inArray(memberInvites.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(members).where(inArray(members.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds));
    await close();
  });

  describe("the token", () => {
    it("is 43 characters of 32 random bytes, and never the same twice", () => {
      const seen = new Set<string>();
      for (let i = 0; i < 50; i++) {
        const token = makeInviteToken();
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        seen.add(token);
      }
      expect(seen.size).toBe(50);
    });

    it("is saved only as a hash, and the invite answer never holds it", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const made = await invite(owner.caller, `new-${run}@example.org`);
      const [row] = await invitesOf(accountId);
      expect(row?.tokenHash).toBe(await hashKeySecret(made.token));
      expect(row?.tokenHash).not.toContain(made.token);
      expect(JSON.stringify(made.invite)).not.toContain(made.token);
    });
  });

  describe("making an invite", () => {
    it("lets an owner and an admin invite, and nobody else", async () => {
      const accountId = await makeAccount();
      for (const role of PERSON_ROLES) {
        const person = await addMember(accountId, role);
        const made = await inviteMemberAs(
          db,
          person.caller,
          { email: `n-${run}-${role}@example.org`, role: "developer" },
          OPTIONS,
        );
        const allowed = role === "owner" || role === "admin";
        expect(made.ok, role).toBe(allowed);
        if (!made.ok) expect(made.error.code, role).toBe("missing_role");
      }
    });

    it("refuses a key and saves nothing, even a key with many scopes", async () => {
      const accountId = await makeAccount();
      const made = await inviteMemberAs(
        db,
        key(accountId),
        { email: `k-${run}@example.org`, role: "developer" },
        OPTIONS,
      );
      expect(made.ok).toBe(false);
      expect(await invitesOf(accountId)).toHaveLength(0);
      expect(await logOf(accountId)).toHaveLength(0);
    });

    it("never makes an owner, and refuses a role that does not exist", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      expect(INVITE_ROLES).toEqual(["admin", "developer", "marketer"]);
      for (const role of ["owner", "root", "", "ADMIN"]) {
        const made = await inviteMemberAs(
          db,
          owner.caller,
          { email: `r-${run}@example.org`, role },
          OPTIONS,
        );
        expect(made.ok, role).toBe(false);
        if (!made.ok) {
          expect(made.error.code, role).toBe("invalid_role");
          expect(made.error.field).toBe("role");
        }
      }
      expect(await invitesOf(accountId)).toHaveLength(0);
    });

    it("refuses a text that is not an address", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      for (const email of ["", "nobody", "a@b", "two@@example.org", " "]) {
        const made = await inviteMemberAs(db, owner.caller, { email, role: "admin" }, OPTIONS);
        expect(made.ok, email).toBe(false);
        if (!made.ok) expect(made.error.code, email).toBe("invalid_email");
      }
    });

    it("saves the address in lower case, with a seven day limit and one log entry by ID", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const now = new Date("2027-01-02T10:00:00Z");
      const made = await invite(owner.caller, `  Mixed-${run}@Example.ORG `, "marketer", { now });
      expect(made.invite.email).toBe(`mixed-${run}@example.org`);
      expect(made.invite.status).toBe("pending");
      expect(made.invite.expiresAt.getTime() - now.getTime()).toBe(INVITE_VALID_MS);
      expect(INVITE_VALID_MS).toBe(7 * 24 * 60 * 60 * 1000);
      const log = await logOf(accountId);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        actorType: "person",
        actorId: owner.userId,
        action: "invite.created.marketer",
        targetType: "invite",
        targetId: made.invite.id,
      });
      expect(JSON.stringify(log)).not.toContain("example.org");
      expect(JSON.stringify(log)).not.toContain(made.token);
    });

    it("refuses a person who is in the account already, whatever the case of the address", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const mate = await addMember(accountId, "developer");
      const made = await inviteMemberAs(
        db,
        owner.caller,
        { email: mate.email.toUpperCase(), role: "admin" },
        OPTIONS,
      );
      expect(made.ok).toBe(false);
      if (!made.ok) {
        expect(made.error.code).toBe("already_member");
        expect(made.error.field).toBe("email");
      }
      expect(await invitesOf(accountId)).toHaveLength(0);
    });

    it("lets a person who is in another account be invited", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const other = await outsider();
      const made = await inviteMemberAs(
        db,
        owner.caller,
        { email: other.email, role: "developer" },
        OPTIONS,
      );
      expect(made.ok).toBe(true);
    });

    it("ends the old invite for the same address, so send again works and the old link stops", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const first = await invite(owner.caller, person.email);
      const second = await invite(owner.caller, person.email, "admin");
      const open = (await invitesOf(accountId)).filter(
        (row) => row.acceptedAt === null && row.revokedAt === null,
      );
      expect(open).toHaveLength(1);
      expect(open[0]?.id).toBe(second.invite.id);
      expect(first.invite.id).not.toBe(second.invite.id);
      const old = await acceptInviteAs(db, person.caller, { token: first.token });
      expect(old.ok).toBe(false);
      const fresh = await acceptInviteAs(db, person.caller, { token: second.token });
      expect(fresh).toMatchObject({ ok: true, accountId, role: "admin", joined: true });
    });

    it("does not let two calls at the same time make two open invites for one address", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const email = `race-${run}@example.org`;
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map(() =>
          inviteMemberAs(db, owner.caller, { email, role: "developer" }, OPTIONS),
        ),
      );
      expect(results.every((result) => result.ok)).toBe(true);
      const open = (await invitesOf(accountId)).filter((row) => row.revokedAt === null);
      expect(open).toHaveLength(1);
    });

    it("makes one invite for one Idempotency-Key, and gives no second token", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const first = await invite(owner.caller, `idem-${run}@example.org`, "developer", {
        idempotencyKey: "same-key",
      });
      const again = await inviteMemberAs(
        db,
        owner.caller,
        { email: `idem-${run}@example.org`, role: "developer", idempotencyKey: "same-key" },
        OPTIONS,
      );
      expect(again).toMatchObject({ ok: true, duplicate: true, token: null });
      if (again.ok) expect(again.invite.id).toBe(first.invite.id);
      expect(await invitesOf(accountId)).toHaveLength(1);
      expect(await logOf(accountId)).toHaveLength(1);
    });

    it("keeps an Idempotency-Key inside one account", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const ownerA = await addMember(a, "owner");
      const ownerB = await addMember(b, "owner");
      await invite(ownerA.caller, `ka-${run}@example.org`, "developer", { idempotencyKey: "k1" });
      const made = await invite(ownerB.caller, `kb-${run}@example.org`, "developer", {
        idempotencyKey: "k1",
      });
      expect(made.duplicate).toBe(false);
      expect(await invitesOf(b)).toHaveLength(1);
    });

    it("stops at the daily limit, counts ended invites too, and starts again after a day", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const now = new Date("2027-01-02T10:00:00Z");
      for (let i = 0; i < 3; i++) {
        await invite(owner.caller, `lim-${run}@example.org`, "developer", { now, perDay: 3 });
      }
      const blocked = await inviteMemberAs(
        db,
        owner.caller,
        { email: `other-${run}@example.org`, role: "developer" },
        { perDay: 3, now },
      );
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.error.code).toBe("too_many_invites");
      const later = new Date(now.getTime() + 24 * 60 * 60 * 1000 + 1000);
      const allowed = await inviteMemberAs(
        db,
        owner.caller,
        { email: `other-${run}@example.org`, role: "developer" },
        { perDay: 3, now: later },
      );
      expect(allowed.ok).toBe(true);
    });

    it("counts invites of the last 24 hours only: one 13 hours ago counts, one 25 hours ago does not", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const now = new Date("2027-01-02T12:00:00Z");
      const hours = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000);
      await invite(owner.caller, `w1-${run}@example.org`, "developer", { now: hours(25) });
      await invite(owner.caller, `w2-${run}@example.org`, "developer", { now: hours(13) });
      // Only the one from 13 hours ago counts, so a limit of 2 still has room for one more...
      const room = await inviteMemberAs(
        db,
        owner.caller,
        { email: `w3-${run}@example.org`, role: "developer" },
        { perDay: 2, now },
      );
      expect(room.ok).toBe(true);
      // ...and then the limit is reached.
      const full = await inviteMemberAs(
        db,
        owner.caller,
        { email: `w4-${run}@example.org`, role: "developer" },
        { perDay: 2, now },
      );
      expect(full.ok).toBe(false);
    });

    it("ends only the old invite of the same address in the same account, never one of another account", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const ownerA = await addMember(a, "owner");
      const ownerB = await addMember(b, "owner");
      const person = await outsider();
      const inA = await invite(ownerA.caller, person.email);
      const other = await invite(ownerA.caller, `other-${run}@example.org`);
      await invite(ownerB.caller, person.email);
      const rows = await db.select().from(memberInvites).where(eq(memberInvites.accountId, a));
      expect(rows.find((row) => row.id === inA.invite.id)?.revokedAt).toBeNull();
      expect(rows.find((row) => row.id === other.invite.id)?.revokedAt).toBeNull();
      expect((await acceptInviteAs(db, person.caller, { token: inA.token })).ok).toBe(true);
    });

    it("counts the limit for each account on its own", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const ownerA = await addMember(a, "owner");
      const ownerB = await addMember(b, "owner");
      await invite(ownerA.caller, `one-${run}@example.org`, "developer", { perDay: 1 });
      const made = await inviteMemberAs(
        db,
        ownerB.caller,
        { email: `two-${run}@example.org`, role: "developer" },
        { perDay: 1 },
      );
      expect(made.ok).toBe(true);
    });
  });

  describe("listing and ending invites", () => {
    it("lists the invites of the account only, newest first, with a status", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const ownerA = await addMember(a, "admin");
      const ownerB = await addMember(b, "owner");
      const t = Date.parse("2027-01-02T10:00:00Z");
      const one = await invite(ownerA.caller, `l1-${run}@example.org`, "developer", {
        now: new Date(t),
      });
      const two = await invite(ownerA.caller, `l2-${run}@example.org`, "marketer", {
        now: new Date(t + 1000),
      });
      await invite(ownerB.caller, `l3-${run}@example.org`);
      await revokeInviteAs(db, ownerA.caller, { inviteId: one.invite.id }, new Date(t + 2000));
      const listed = await listInvitesAs(db, ownerA.caller, {}, new Date(t + 3000));
      expect(listed.ok).toBe(true);
      if (!listed.ok) return;
      expect(listed.invites.map((row) => [row.id, row.status])).toEqual([
        [two.invite.id, "pending"],
        [one.invite.id, "revoked"],
      ]);
      expect(JSON.stringify(listed)).not.toContain(one.token);
      const late = await listInvitesAs(
        db,
        ownerA.caller,
        {},
        new Date(t + INVITE_VALID_MS + 10_000),
      );
      if (late.ok) expect(late.invites[0]?.status).toBe("expired");
    });

    it("pages with a cursor and refuses a bad one", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const t = Date.parse("2027-01-02T10:00:00Z");
      for (let i = 0; i < 3; i++) {
        await invite(owner.caller, `pg${i}-${run}@example.org`, "developer", {
          now: new Date(t + i * 1000),
        });
      }
      const first = await listInvitesAs(db, owner.caller, { limit: 2 });
      expect(first.ok && first.invites.length).toBe(2);
      if (!first.ok || first.nextCursor === null) throw new Error("No next page.");
      const second = await listInvitesAs(db, owner.caller, { limit: 2, cursor: first.nextCursor });
      expect(second.ok && second.invites.length).toBe(1);
      if (second.ok) expect(second.nextCursor).toBeNull();
      const bad = await listInvitesAs(db, owner.caller, { cursor: "nonsense" });
      expect(bad.ok).toBe(false);
    });

    it("refuses a developer, a marketer and a key on the list", async () => {
      const accountId = await makeAccount();
      for (const role of ["developer", "marketer"] as const) {
        const person = await addMember(accountId, role);
        const listed = await listInvitesAs(db, person.caller, {});
        expect(listed.ok, role).toBe(false);
      }
      expect((await listInvitesAs(db, key(accountId), {})).ok).toBe(false);
    });

    it("ends an invite once, writes one log entry, and says nothing changed the second time", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const made = await invite(owner.caller, `end-${run}@example.org`);
      const first = await revokeInviteAs(db, owner.caller, { inviteId: made.invite.id });
      const second = await revokeInviteAs(db, owner.caller, { inviteId: made.invite.id });
      expect(first).toEqual({ ok: true, id: made.invite.id, changed: true });
      expect(second).toEqual({ ok: true, id: made.invite.id, changed: false });
      const ended = (await logOf(accountId)).filter((row) => row.action === "invite.revoked");
      expect(ended).toHaveLength(1);
      expect(ended[0]?.targetId).toBe(made.invite.id);
    });

    it("gives another account's invite and a missing one the same 404 answer, and changes nothing", async () => {
      const a = await makeAccount();
      const b = await makeAccount();
      const ownerA = await addMember(a, "owner");
      const ownerB = await addMember(b, "owner");
      const theirs = await invite(ownerB.caller, `theirs-${run}@example.org`);
      const real = await revokeInviteAs(db, ownerA.caller, { inviteId: theirs.invite.id });
      const missing = await revokeInviteAs(db, ownerA.caller, {
        inviteId: `inv_${"z".repeat(24)}`,
      });
      const garbage = await revokeInviteAs(db, ownerA.caller, { inviteId: "nonsense" });
      expect(real).toEqual(missing);
      expect(garbage).toEqual(missing);
      expect(real.ok).toBe(false);
      const [row] = await db
        .select()
        .from(memberInvites)
        .where(eq(memberInvites.id, theirs.invite.id));
      expect(row?.revokedAt).toBeNull();
    });

    it("does not end an invite that was used, and refuses a key, a developer and a marketer", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const made = await invite(owner.caller, person.email);
      await acceptInviteAs(db, person.caller, { token: made.token });
      const used = await revokeInviteAs(db, owner.caller, { inviteId: made.invite.id });
      expect(used.ok).toBe(false);
      if (!used.ok) expect(used.error.code).toBe("invite_already_used");
      const open = await invite(owner.caller, `open-${run}@example.org`);
      for (const role of ["developer", "marketer"] as const) {
        const other = await addMember(accountId, role);
        expect((await revokeInviteAs(db, other.caller, { inviteId: open.invite.id })).ok).toBe(
          false,
        );
      }
      expect((await revokeInviteAs(db, key(accountId), { inviteId: open.invite.id })).ok).toBe(
        false,
      );
      const [row] = await db
        .select()
        .from(memberInvites)
        .where(eq(memberInvites.id, open.invite.id));
      expect(row?.revokedAt).toBeNull();
    });
  });

  describe("accepting an invite", () => {
    it("makes the person a member with the role of the invite, and logs it by ID", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const made = await invite(owner.caller, person.email, "marketer");
      const accepted = await acceptInviteAs(db, person.caller, { token: made.token });
      expect(accepted).toEqual({ ok: true, accountId, role: "marketer", joined: true });
      const [member] = await db
        .select()
        .from(members)
        .where(and(eq(members.accountId, accountId), eq(members.userId, person.userId)));
      expect(member?.role).toBe("marketer");
      const log = (await logOf(accountId)).filter((row) => row.action.startsWith("member.joined"));
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        actorId: person.userId,
        action: "member.joined.marketer",
        targetType: "member",
        targetId: member?.id,
      });
      expect(JSON.stringify(await logOf(accountId))).not.toContain(made.token);
      expect(JSON.stringify(await logOf(accountId))).not.toContain("example.org");
      const list = await listInvitesAs(db, owner.caller, {});
      if (list.ok) expect(list.invites[0]?.status).toBe("accepted");
    });

    it("works for a person in any role in their own workspace", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      for (const role of PERSON_ROLES) {
        const own = await makeAccount();
        const person = await addMember(own, role);
        const made = await invite(owner.caller, person.email);
        const accepted = await acceptInviteAs(db, person.caller, { token: made.token });
        expect(accepted.ok, role).toBe(true);
      }
    });

    it("uses the address of the invite in any case, with the person's address in any case", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const made = await invite(owner.caller, person.email.toUpperCase());
      const accepted = await acceptInviteAs(db, person.caller, { token: made.token });
      expect(accepted.ok).toBe(true);
    });

    it("gives one plain answer for every token that does not work, and changes nothing", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const stranger = await outsider();
      const now = new Date("2027-01-02T10:00:00Z");

      const wrongAddress = await invite(owner.caller, person.email, "developer", { now });
      const old = await invite(owner.caller, `old-${run}@example.org`, "developer", { now });
      const ended = await invite(owner.caller, `ended-${run}@example.org`, "developer", { now });
      await revokeInviteAs(db, owner.caller, { inviteId: ended.invite.id }, now);
      const used = await invite(owner.caller, stranger.email, "developer", { now });
      await acceptInviteAs(db, stranger.caller, { token: used.token }, now);

      const answers = [
        await acceptInviteAs(db, stranger.caller, { token: wrongAddress.token }, now),
        await acceptInviteAs(db, person.caller, { token: makeInviteToken() }, now),
        await acceptInviteAs(db, person.caller, { token: "short" }, now),
        await acceptInviteAs(db, person.caller, { token: "" }, now),
        await acceptInviteAs(db, stranger.caller, { token: used.token }, now),
        await acceptInviteAs(
          db,
          person.caller,
          { token: old.token },
          new Date(now.getTime() + INVITE_VALID_MS + 1),
        ),
      ];
      const endedAnswer = await acceptInviteAs(db, stranger.caller, { token: ended.token }, now);
      const errors = [...answers, endedAnswer].map((answer) => {
        expect(answer.ok).toBe(false);
        return answer.ok ? null : answer.error;
      });
      expect(errors[0]?.code).toBe("invite_not_found");
      for (const error of errors) expect(error).toEqual(errors[0]);
      const rows = await db
        .select()
        .from(members)
        .where(and(eq(members.accountId, accountId), eq(members.userId, person.userId)));
      expect(rows).toHaveLength(0);
      const [row] = await db
        .select()
        .from(memberInvites)
        .where(eq(memberInvites.id, wrongAddress.invite.id));
      expect(row?.acceptedAt).toBeNull();
    });

    it("accepts on the last second and refuses at the time the invite ends", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const now = new Date("2027-01-02T10:00:00Z");
      const a = await outsider();
      const b = await outsider();
      const one = await invite(owner.caller, a.email, "developer", { now });
      const two = await invite(owner.caller, b.email, "developer", { now });
      const end = now.getTime() + INVITE_VALID_MS;
      expect((await acceptInviteAs(db, a.caller, { token: one.token }, new Date(end - 1))).ok).toBe(
        true,
      );
      expect((await acceptInviteAs(db, b.caller, { token: two.token }, new Date(end))).ok).toBe(
        false,
      );
    });

    it("accepts only a token of the shape that we make", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const long = "a".repeat(101);
      const made = await inviteMemberAs(
        db,
        owner.caller,
        { email: person.email, role: "developer" },
        { ...OPTIONS, makeToken: () => long },
      );
      expect(made.ok).toBe(true);
      const refused = await acceptInviteAs(db, person.caller, { token: long });
      expect(refused.ok).toBe(false);
    });

    it("refuses a key, and the token stays open", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const made = await invite(owner.caller, person.email);
      const refused = await acceptInviteAs(db, key(accountId), { token: made.token });
      expect(refused.ok).toBe(false);
      const still = await acceptInviteAs(db, person.caller, { token: made.token });
      expect(still.ok).toBe(true);
    });

    it("lets only one of two calls at the same time join, and the person is a member once", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const made = await invite(owner.caller, person.email);
      const results = await Promise.all([
        acceptInviteAs(db, person.caller, { token: made.token }),
        acceptInviteAs(db, person.caller, { token: made.token }),
        acceptInviteAs(db, person.caller, { token: made.token }),
      ]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      const rows = await db
        .select()
        .from(members)
        .where(and(eq(members.accountId, accountId), eq(members.userId, person.userId)));
      expect(rows).toHaveLength(1);
    });

    it("keeps the role of a person who is a member already, and says joined is false", async () => {
      const accountId = await makeAccount();
      const owner = await addMember(accountId, "owner");
      const person = await outsider();
      const made = await invite(owner.caller, person.email, "marketer");
      // The person joined by another way before they used the link.
      await db.insert(members).values({ accountId, userId: person.userId, role: "admin" });
      const accepted = await acceptInviteAs(db, person.caller, { token: made.token });
      expect(accepted).toEqual({ ok: true, accountId, role: "admin", joined: false });
      const rows = await db
        .select()
        .from(members)
        .where(and(eq(members.accountId, accountId), eq(members.userId, person.userId)));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.role).toBe("admin");
      expect(
        (await logOf(accountId)).filter((row) => row.action.startsWith("member.joined")),
      ).toHaveLength(0);
    });
  });

  describe("the accounts of a person", () => {
    it("lists every account, the oldest place first, with the role", async () => {
      const first = await makeAccount();
      const person = await addMember(first, "owner");
      const second = await makeAccount();
      await db
        .insert(members)
        .values({ accountId: second, userId: person.userId, role: "marketer" });
      const list = await listMyAccounts(db, person.userId);
      expect(list.map((row) => [row.id, row.role])).toEqual([
        [first, "owner"],
        [second, "marketer"],
      ]);
      expect(list[0]?.name).toMatch(/^Example Invites/);
    });

    it("orders by the time of the place, not by the order the rows were saved", async () => {
      const first = await makeAccount();
      const person = await addMember(first, "owner");
      const second = await makeAccount();
      // The place in `second` is saved later, but it is the older one.
      await db.insert(members).values({
        accountId: second,
        userId: person.userId,
        role: "marketer",
        createdAt: new Date("2020-01-01T00:00:00Z"),
      });
      const list = await listMyAccounts(db, person.userId);
      expect(list.map((row) => row.id)).toEqual([second, first]);
    });

    it("lists no account for a person with no place, and never another person's", async () => {
      const lonely = await makePerson("lonely");
      expect(await listMyAccounts(db, lonely.id)).toEqual([]);
      const other = await outsider();
      const mine = await listMyAccounts(db, other.userId);
      expect(mine).toHaveLength(1);
    });
  });
});
