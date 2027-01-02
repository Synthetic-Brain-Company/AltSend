import {
  account,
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
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "./create-auth.js";

// Invite-only sign-up (D-154): a person may sign up only with an address that has an open invite.
// Needs a migrated database: set DATABASE_URL (see `pnpm test:db`).
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const BASE = "https://api.example.test";
const PASSWORD = "correct horse battery";
const HOUR = 60 * 60 * 1000;

describe("sign-up by invite only", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const base = { secret: "s".repeat(40), baseUrl: BASE, trustedOrigins: [BASE] };
  const closed = createAuth({ db, config: { ...base, inviteOnlySignUp: true } });
  const open = createAuth({ db, config: base });
  const emails: string[] = [];
  let hostAccountId = "";
  let counter = 0;
  // This file has its own range of network addresses, for the rate limit of sign-up.
  let ipCounter = 0;
  const ip = () => `100.64.81.${(ipCounter++ % 250) + 1}`;

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.81.%'`);
    const [made] = await db
      .insert(accounts)
      .values({ name: `Example Host ${run}` })
      .returning();
    hostAccountId = made?.id ?? "";
  });

  afterAll(async () => {
    const rows =
      emails.length === 0 ? [] : await db.select().from(user).where(inArray(user.email, emails));
    const userIds = rows.map((row) => row.id);
    const accountIds = [hostAccountId];
    if (userIds.length > 0) {
      const memberRows = await db.select().from(members).where(inArray(members.userId, userIds));
      accountIds.push(...memberRows.map((row) => row.accountId));
      await db.delete(members).where(inArray(members.userId, userIds));
    }
    await db.delete(memberInvites).where(eq(memberInvites.accountId, hostAccountId));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    if (userIds.length > 0) {
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.81.%'`);
    await close();
  });

  async function invite(
    email: string,
    dates: { expiresAt?: Date; acceptedAt?: Date; revokedAt?: Date } = {},
  ) {
    await db.insert(memberInvites).values({
      accountId: hostAccountId,
      email,
      role: "developer",
      tokenHash: `hash-${run}-${++counter}`,
      expiresAt: new Date(Date.now() + HOUR),
      ...dates,
    });
  }

  async function signUp(auth: typeof closed, email: string) {
    emails.push(email.toLowerCase());
    const response = await auth.handler(
      new Request(`${BASE}/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip() },
        body: JSON.stringify({ name: "Example person", email, password: PASSWORD }),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      body: JSON.parse(text) as { code?: string; message?: string },
    };
  }

  const userCount = async (email: string) =>
    (await db.select().from(user).where(eq(user.email, email.toLowerCase()))).length;

  it("lets a person sign up when their address has an open invite, in any case", async () => {
    const email = `ok-${run}-${++counter}@example.org`;
    await invite(email);
    const made = await signUp(closed, email.toUpperCase());
    expect(made.status).toBe(200);
    expect(await userCount(email)).toBe(1);
    // The new person has their own workspace, as with any sign-up.
    const [person] = await db.select().from(user).where(eq(user.email, email));
    const places = await db
      .select()
      .from(members)
      .where(eq(members.userId, person?.id ?? ""));
    expect(places).toHaveLength(1);
  });

  it("refuses an address with no invite, with code SIGN_UP_CLOSED, and makes no person and no workspace", async () => {
    const email = `none-${run}-${++counter}@example.org`;
    const made = await signUp(closed, email);
    expect(made.status).toBe(403);
    expect(made.body.code).toBe("SIGN_UP_CLOSED");
    expect(made.body.message).toContain("invite");
    expect(await userCount(email)).toBe(0);
  });

  it("refuses an address whose invite is used, ended or run out", async () => {
    const used = `used-${run}-${++counter}@example.org`;
    const ended = `ended-${run}-${++counter}@example.org`;
    const old = `old-${run}-${++counter}@example.org`;
    await invite(used, { acceptedAt: new Date() });
    await invite(ended, { revokedAt: new Date() });
    await invite(old, { expiresAt: new Date(Date.now() - 1000) });
    for (const email of [used, ended, old]) {
      const made = await signUp(closed, email);
      expect(made.status, email).toBe(403);
      expect(made.body.code, email).toBe("SIGN_UP_CLOSED");
      expect(await userCount(email), email).toBe(0);
    }
  });

  it("refuses an address that is only similar to the invited one", async () => {
    const email = `exact-${run}-${++counter}@example.org`;
    await invite(email);
    for (const other of [
      `x${email}`,
      email.replace("@", "+tag@"),
      email.replace("example.org", "example.com"),
      email.replace("exact", "exac"),
    ]) {
      const made = await signUp(closed, other);
      expect(made.status, other).toBe(403);
    }
  });

  it("gives the same answer for an address with no invite and one with a used invite", async () => {
    const a = await signUp(closed, `same-a-${run}-${++counter}@example.org`);
    const usedEmail = `same-b-${run}-${++counter}@example.org`;
    await invite(usedEmail, { acceptedAt: new Date() });
    const b = await signUp(closed, usedEmail);
    expect(a).toEqual(b);
  });

  it("keeps the invite open after the sign-up, so the person can accept it", async () => {
    const email = `keep-${run}-${++counter}@example.org`;
    await invite(email);
    await signUp(closed, email);
    const [row] = await db.select().from(memberInvites).where(eq(memberInvites.email, email));
    expect(row?.acceptedAt).toBeNull();
    expect(row?.revokedAt).toBeNull();
  });

  it("lets anyone sign up when the mode is open, with or without an invite", async () => {
    const email = `open-${run}-${++counter}@example.org`;
    const made = await signUp(open, email);
    expect(made.status).toBe(200);
    expect(await userCount(email)).toBe(1);
  });
});
