import {
  accounts,
  activityLogEntries,
  createDb,
  eq,
  inArray,
  memberInvites,
  members,
  rateLimit,
  session,
  sql,
  user,
  verification,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { cleanSignIn } from "./clean-sign-in.js";

// The clean-up of sign-in rows (D-154), with a real Postgres. Run `pnpm db:migrate:local`, then
// `pnpm test:db`. The rows that these tests make are dated long ago or far ahead, so rows of other
// tests, which are from this hour, are never the oldest and never old enough to go.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const DAY = 24 * 60 * 60 * 1000;
const RETENTION = 30 * DAY;

describe("the sign-in clean-up", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const userIds: string[] = [];
  const accountIds: string[] = [];
  const sessionIds: string[] = [];
  const limitKeys: string[] = [];
  const verificationIds: string[] = [];
  let counter = 0;
  // The time of the run. Rows are dated against it.
  const now = new Date("2027-01-02T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const CLEAN = { retentionMs: RETENTION, batchSize: 1000 };

  // Rows far in the past, so that these runs only find rows of this file: one with a fixed `now`
  // in 2027 would find rows of other tests (which are from the real time) as not old yet, because
  // they are dated after 2027-01-02 minus 30 days.
  async function makePerson() {
    const n = ++counter;
    const [person] = await db
      .insert(user)
      .values({ name: `Example ${n}`, email: `clean-${run}-${n}@example.org` })
      .returning();
    if (!person) throw new Error("Setup failed.");
    userIds.push(person.id);
    return person.id;
  }

  async function makeSession(userId: string, expiresAt: Date) {
    const [row] = await db
      .insert(session)
      .values({
        token: `tok-${run}-${++counter}`,
        expiresAt,
        updatedAt: now,
        userId,
        ipAddress: "203.0.113.9",
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    sessionIds.push(row.id);
    return row.id;
  }

  async function makeCount(lastRequest: Date) {
    const key = `198.51.100.${(counter % 200) + 1}-${run}-${++counter}/sign-in/email`;
    limitKeys.push(key);
    await db.insert(rateLimit).values({ key, count: 3, lastRequest: lastRequest.getTime() });
    return key;
  }

  async function makeLink(expiresAt: Date) {
    const [row] = await db
      .insert(verification)
      .values({ identifier: `id-${run}-${++counter}`, value: `value-${run}`, expiresAt })
      .returning();
    if (!row) throw new Error("Setup failed.");
    verificationIds.push(row.id);
    return row.id;
  }

  async function makeAccount() {
    const [row] = await db
      .insert(accounts)
      .values({ name: `Example Clean ${++counter}` })
      .returning();
    if (!row) throw new Error("Setup failed.");
    accountIds.push(row.id);
    return row.id;
  }

  async function makeInvite(
    accountId: string,
    dates: { expiresAt: Date; acceptedAt?: Date; revokedAt?: Date },
  ) {
    const [row] = await db
      .insert(memberInvites)
      .values({
        accountId,
        email: `invitee-${run}-${++counter}@example.org`,
        role: "developer",
        tokenHash: `hash-${run}-${counter}`,
        ...dates,
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  const exists = {
    session: async (id: string) =>
      (await db.select().from(session).where(eq(session.id, id))).length === 1,
    count: async (key: string) =>
      (await db.select().from(rateLimit).where(eq(rateLimit.key, key))).length === 1,
    link: async (id: string) =>
      (await db.select().from(verification).where(eq(verification.id, id))).length === 1,
    invite: async (id: string) =>
      (await db.select().from(memberInvites).where(eq(memberInvites.id, id))).length === 1,
  };

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(memberInvites).where(inArray(memberInvites.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    if (sessionIds.length > 0) await db.delete(session).where(inArray(session.id, sessionIds));
    if (limitKeys.length > 0) await db.delete(rateLimit).where(inArray(rateLimit.key, limitKeys));
    if (verificationIds.length > 0) {
      await db.delete(verification).where(inArray(verification.id, verificationIds));
    }
    if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds));
    await close();
  });

  // The rows of the other tests are from the real time, which is after `now` minus the retention,
  // so they stay. These tests use a `now` in the past, so a row of this file that is "old" is old
  // for the run and a row of another test is "in the future" for it.
  it("deletes a session that ran out before the retention time, and keeps the rest", async () => {
    const person = await makePerson();
    const old = await makeSession(person, ago(RETENTION + 1000));
    const justOut = await makeSession(person, ago(RETENTION - 1000));
    const working = await makeSession(person, new Date(now.getTime() + DAY));
    const summary = await cleanSignIn(db, { now: () => now }, CLEAN);
    expect(summary.sessions).toBeGreaterThanOrEqual(1);
    expect(await exists.session(old)).toBe(false);
    expect(await exists.session(justOut)).toBe(true);
    expect(await exists.session(working)).toBe(true);
  });

  it("deletes a rate limit count last used before the retention time, and keeps a fresh one", async () => {
    const old = await makeCount(ago(RETENTION + 1000));
    const recent = await makeCount(ago(RETENTION - 1000));
    const fresh = await makeCount(now);
    const summary = await cleanSignIn(db, { now: () => now }, CLEAN);
    expect(summary.rateLimits).toBeGreaterThanOrEqual(1);
    expect(await exists.count(old)).toBe(false);
    expect(await exists.count(recent)).toBe(true);
    expect(await exists.count(fresh)).toBe(true);
  });

  it("deletes a link that ran out before the retention time, and keeps one that works", async () => {
    const old = await makeLink(ago(RETENTION + 1000));
    const recent = await makeLink(ago(RETENTION - 1000));
    const working = await makeLink(new Date(now.getTime() + 3600_000));
    const summary = await cleanSignIn(db, { now: () => now }, CLEAN);
    expect(summary.verifications).toBeGreaterThanOrEqual(1);
    expect(await exists.link(old)).toBe(false);
    expect(await exists.link(recent)).toBe(true);
    expect(await exists.link(working)).toBe(true);
  });

  it("deletes an invite that finished before the retention time, whichever way it finished", async () => {
    const account = await makeAccount();
    const old = ago(RETENTION + 1000);
    const recent = ago(RETENTION - 1000);
    const used = await makeInvite(account, {
      expiresAt: new Date(now.getTime() + DAY),
      acceptedAt: old,
    });
    const ended = await makeInvite(account, {
      expiresAt: new Date(now.getTime() + DAY),
      revokedAt: old,
    });
    const ranOut = await makeInvite(account, { expiresAt: old });
    const usedRecently = await makeInvite(account, {
      expiresAt: new Date(now.getTime() + DAY),
      acceptedAt: recent,
    });
    const endedRecently = await makeInvite(account, {
      expiresAt: new Date(now.getTime() + DAY),
      revokedAt: recent,
    });
    const ranOutRecently = await makeInvite(account, { expiresAt: recent });
    const open = await makeInvite(account, { expiresAt: new Date(now.getTime() + DAY) });
    const openLong = await makeInvite(account, { expiresAt: new Date(now.getTime() + 7 * DAY) });
    const summary = await cleanSignIn(db, { now: () => now }, CLEAN);
    expect(summary.invites).toBe(3);
    for (const id of [used, ended, ranOut]) expect(await exists.invite(id), id).toBe(false);
    for (const id of [usedRecently, endedRecently, ranOutRecently, open, openLong]) {
      expect(await exists.invite(id), id).toBe(true);
    }
  });

  it("never deletes an invite that still works, however old it was made", async () => {
    const account = await makeAccount();
    const open = await makeInvite(account, { expiresAt: new Date(now.getTime() + 1000) });
    await db
      .update(memberInvites)
      .set({ createdAt: ago(400 * DAY) })
      .where(eq(memberInvites.id, open));
    await cleanSignIn(db, { now: () => now }, CLEAN);
    expect(await exists.invite(open)).toBe(true);
  });

  it("touches no person, no account, no member and no log entry", async () => {
    const person = await makePerson();
    const account = await makeAccount();
    await db.insert(members).values({ accountId: account, userId: person, role: "owner" });
    await makeSession(person, ago(RETENTION + 5 * DAY));
    const before = {
      users: await db.select().from(user).where(eq(user.id, person)),
      accounts: await db.select().from(accounts).where(eq(accounts.id, account)),
      members: await db.select().from(members).where(eq(members.accountId, account)),
    };
    const logBefore = (
      await db.select({ n: sql<number>`count(*)::int` }).from(activityLogEntries)
    )[0]?.n;
    await cleanSignIn(db, { now: () => now }, CLEAN);
    expect(await db.select().from(user).where(eq(user.id, person))).toEqual(before.users);
    expect(await db.select().from(accounts).where(eq(accounts.id, account))).toEqual(
      before.accounts,
    );
    expect(await db.select().from(members).where(eq(members.accountId, account))).toEqual(
      before.members,
    );
    const logAfter = (
      await db.select({ n: sql<number>`count(*)::int` }).from(activityLogEntries)
    )[0]?.n;
    expect(logAfter).toBe(logBefore);
    await db.delete(members).where(eq(members.accountId, account));
  });

  it("deletes at most the batch size of each kind, the oldest first, and the next run goes on", async () => {
    const person = await makePerson();
    const oldest = await makeSession(person, ago(RETENTION + 300 * DAY));
    const middle = await makeSession(person, ago(RETENTION + 200 * DAY));
    const newer = await makeSession(person, ago(RETENTION + 100 * DAY));
    // Rows of earlier runs of other files may be older still, so count what the run deleted.
    const first = await cleanSignIn(
      db,
      { now: () => now },
      { retentionMs: RETENTION, batchSize: 1 },
    );
    expect(first.sessions).toBe(1);
    const left = [oldest, middle, newer].filter(Boolean);
    let remaining = 0;
    for (const id of left) if (await exists.session(id)) remaining += 1;
    expect(remaining).toBeGreaterThanOrEqual(2);
    // Enough runs clear all three.
    for (let i = 0; i < 20; i++) {
      const more = await cleanSignIn(
        db,
        { now: () => now },
        { retentionMs: RETENTION, batchSize: 1 },
      );
      if (more.sessions === 0) break;
    }
    for (const id of left) expect(await exists.session(id), id).toBe(false);
  });

  it("is safe to run twice and at the same moment, and says so with counts only", async () => {
    const person = await makePerson();
    for (let i = 0; i < 5; i++) await makeSession(person, ago(RETENTION + (i + 1) * DAY));
    const runs = await Promise.all([1, 2, 3].map(() => cleanSignIn(db, { now: () => now }, CLEAN)));
    const total = runs.reduce((sum, one) => sum + one.sessions, 0);
    expect(total).toBeGreaterThanOrEqual(5);
    const again = await cleanSignIn(db, { now: () => now }, CLEAN);
    expect(again).toEqual({ sessions: 0, rateLimits: 0, verifications: 0, invites: 0 });
    expect(Object.keys(again).sort()).toEqual([
      "invites",
      "rateLimits",
      "sessions",
      "verifications",
    ]);
  });

  it("uses the retention time it is given", async () => {
    const person = await makePerson();
    const twoDays = await makeSession(person, ago(2 * DAY));
    await cleanSignIn(db, { now: () => now }, { retentionMs: 3 * DAY, batchSize: 1000 });
    expect(await exists.session(twoDays)).toBe(true);
    await cleanSignIn(db, { now: () => now }, { retentionMs: DAY, batchSize: 1000 });
    expect(await exists.session(twoDays)).toBe(false);
  });
});
