import {
  account,
  accounts,
  activityLogEntries,
  createDb,
  eq,
  inArray,
  members,
  rateLimit,
  session,
  sql,
  user,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "./create-auth.js";
import { personFromRequest } from "./person.js";

// The `X-Account-Id` header (D-153): a person who belongs to more than one account picks one.
// The role and the account always come from the `members` table, never from the request.
// Needs a migrated database: set DATABASE_URL (see `pnpm test:db`).
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const BASE = "https://api.example.test";
const APP = "https://app.example.test";
const PASSWORD = "correct horse battery";

describe("the account a person picks with X-Account-Id", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const auth = createAuth({
    db,
    config: { secret: "s".repeat(40), baseUrl: BASE, trustedOrigins: [BASE, APP] },
  });
  const trusted = [BASE, APP];
  const emails: string[] = [];
  const extraAccountIds: string[] = [];
  let counter = 0;
  // This test file has its own range of network addresses, for the rate limit of sign-up.
  let ipCounter = 0;
  const ip = () => `100.64.78.${(ipCounter++ % 250) + 1}`;

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.78.%'`);
  });

  async function signUp(label: string) {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await auth.handler(
      new Request(`${BASE}/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip() },
        body: JSON.stringify({ name: `Example ${label}`, email, password: PASSWORD }),
      }),
    );
    expect(response.status).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const [person] = await db.select().from(user).where(eq(user.email, email));
    const [own] = await db
      .select()
      .from(members)
      .where(eq(members.userId, person?.id ?? ""));
    return { cookie, userId: person?.id ?? "", ownAccountId: own?.accountId ?? "" };
  }

  async function extraAccount() {
    const [made] = await db
      .insert(accounts)
      .values({ name: `Example Picker ${++counter}` })
      .returning();
    if (!made) throw new Error("Setup failed.");
    extraAccountIds.push(made.id);
    return made.id;
  }

  const get = (cookie: string, headers: Record<string, string> = {}, method = "GET") =>
    new Request(`${BASE}/v1/me`, {
      method,
      headers: { cookie, ...(method === "GET" ? {} : { origin: APP }), ...headers },
    });

  afterAll(async () => {
    const rows =
      emails.length === 0 ? [] : await db.select().from(user).where(inArray(user.email, emails));
    const userIds = rows.map((row) => row.id);
    if (userIds.length > 0) {
      const memberRows = await db.select().from(members).where(inArray(members.userId, userIds));
      const accountIds = [...memberRows.map((row) => row.accountId), ...extraAccountIds];
      await db.delete(members).where(inArray(members.userId, userIds));
      if (accountIds.length > 0) {
        await db
          .delete(activityLogEntries)
          .where(inArray(activityLogEntries.accountId, accountIds));
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.78.%'`);
    await close();
  });

  it("uses the oldest account when no header is sent, even when the person joined another", async () => {
    const person = await signUp("default");
    const other = await extraAccount();
    await db.insert(members).values({ accountId: other, userId: person.userId, role: "marketer" });
    const result = await personFromRequest(auth, db, get(person.cookie), trusted);
    expect(result).toMatchObject({
      ok: true,
      person: { accountId: person.ownAccountId, role: "owner" },
    });
  });

  it("uses the account in the header, with the role the person has there", async () => {
    const person = await signUp("pick");
    const other = await extraAccount();
    await db.insert(members).values({ accountId: other, userId: person.userId, role: "marketer" });
    const result = await personFromRequest(
      auth,
      db,
      get(person.cookie, { "x-account-id": other }),
      trusted,
    );
    expect(result).toMatchObject({
      ok: true,
      person: { kind: "person", accountId: other, userId: person.userId, role: "marketer" },
    });
    const own = await personFromRequest(
      auth,
      db,
      get(person.cookie, { "x-account-id": person.ownAccountId }),
      trusted,
    );
    expect(own).toMatchObject({
      ok: true,
      person: { accountId: person.ownAccountId, role: "owner" },
    });
  });

  it("reads the role from the table at once: a role change and a removal act on the next call", async () => {
    const person = await signUp("role");
    const other = await extraAccount();
    await db.insert(members).values({ accountId: other, userId: person.userId, role: "admin" });
    const headers = { "x-account-id": other };
    expect(await personFromRequest(auth, db, get(person.cookie, headers), trusted)).toMatchObject({
      person: { role: "admin" },
    });
    await db.update(members).set({ role: "developer" }).where(eq(members.accountId, other));
    expect(await personFromRequest(auth, db, get(person.cookie, headers), trusted)).toMatchObject({
      person: { role: "developer" },
    });
    await db.delete(members).where(eq(members.accountId, other));
    expect(await personFromRequest(auth, db, get(person.cookie, headers), trusted)).toEqual({
      ok: false,
      reason: "account_not_found",
    });
  });

  it("gives one answer for an account of another person, one that does not exist, and a bad ID", async () => {
    const a = await signUp("mine");
    const b = await signUp("theirs");
    const answers = [];
    for (const wanted of [
      b.ownAccountId,
      `acc_${"z".repeat(24)}`,
      "nonsense",
      "",
      "acc_short",
      a.ownAccountId.toUpperCase(),
      `${a.ownAccountId}x`,
    ]) {
      answers.push(
        await personFromRequest(auth, db, get(a.cookie, { "x-account-id": wanted }), trusted),
      );
    }
    for (const answer of answers)
      expect(answer).toEqual({ ok: false, reason: "account_not_found" });
  });

  it("checks the sign-in before the header, so a person who is not signed in learns nothing", async () => {
    const b = await signUp("secret");
    const result = await personFromRequest(
      auth,
      db,
      get("", { "x-account-id": b.ownAccountId }),
      trusted,
    );
    expect(result).toEqual({ ok: false, reason: "not_signed_in" });
  });

  it("checks the web address first on a call that changes something, with the header as well", async () => {
    const person = await signUp("origin");
    const bad = new Request(`${BASE}/v1/team/invites`, {
      method: "POST",
      headers: { cookie: person.cookie, "x-account-id": person.ownAccountId },
    });
    expect(await personFromRequest(auth, db, bad, trusted)).toEqual({
      ok: false,
      reason: "invalid_origin",
    });
    const good = get(person.cookie, { "x-account-id": person.ownAccountId }, "POST");
    expect(await personFromRequest(auth, db, good, trusted)).toMatchObject({ ok: true });
  });
});
