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
import { ensureWorkspace } from "./workspace.js";

// Sign-in (D-139) against a real Postgres, through the same handler that the Worker uses. Needs a
// migrated database: set DATABASE_URL (see `pnpm test:db`).
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const BASE = "https://api.example.test";
const APP = "https://app.example.test";
const PASSWORD = "correct horse battery";

describe("sign-in", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const auth = createAuth({
    db,
    config: {
      secret: "s".repeat(40),
      baseUrl: BASE,
      trustedOrigins: [BASE, APP],
    },
  });
  const trusted = [BASE, APP];
  const emails: string[] = [];
  const ips: string[] = [];
  let counter = 0;

  // A different network address for each call, so the rate limit of one test never reaches another.
  let ipCounter = 10;
  const freshIp = () => {
    const ip = `198.51.100.${(ipCounter++ % 250) + 1}`;
    ips.push(ip);
    return ip;
  };

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    auth.handler(
      new Request(`${BASE}/auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: BASE,
          "cf-connecting-ip": freshIp(),
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );

  async function signUp(label: string, password = PASSWORD) {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await post("/sign-up/email", { name: `Example ${label}`, email, password });
    return { email, response, cookie: cookieOf(response) };
  }

  function cookieOf(response: Response): string {
    return response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
  }

  const request = (cookie: string, method = "GET", headers: Record<string, string> = {}) =>
    new Request(`${BASE}/v1/me`, { method, headers: { cookie, ...headers } });

  async function userOf(email: string) {
    const [row] = await db.select().from(user).where(eq(user.email, email));
    return row;
  }

  // The addresses 198.51.100.x are for documents and tests, and only this file uses them. Rows that
  // an earlier run left behind would count against this run.
  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.51.100.%'`);
  });

  afterAll(async () => {
    const rows =
      emails.length === 0 ? [] : await db.select().from(user).where(inArray(user.email, emails));
    const userIds = rows.map((row) => row.id);
    if (userIds.length > 0) {
      const memberRows = await db.select().from(members).where(inArray(members.userId, userIds));
      const accountIds = memberRows.map((row) => row.accountId);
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
    for (const ip of ips) await db.delete(rateLimit).where(sql`${rateLimit.key} like ${`${ip}%`}`);
    await close();
  });

  describe("sign up", () => {
    it("makes a person, a workspace of which they are the owner, and a signed-in session", async () => {
      const { email, response, cookie } = await signUp("owner");
      expect(response.status).toBe(200);
      expect(cookie).not.toBe("");
      const person = await userOf(email);
      expect(person?.id).toMatch(/^usr_[0-9A-Za-z]{24}$/);
      const rows = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ role: "owner" });
      expect(rows[0]?.id).toMatch(/^mem_[0-9A-Za-z]{24}$/);
      const [workspace] = await db
        .select()
        .from(accounts)
        .where(eq(accounts.id, rows[0]?.accountId ?? ""));
      expect(workspace?.id).toMatch(/^acc_[0-9A-Za-z]{24}$/);
    });

    it("writes one log entry that names rows by ID and holds no name or address", async () => {
      const { email } = await signUp("logged");
      const person = await userOf(email);
      const [member] = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, member?.accountId ?? ""));
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorType: "person",
        actorId: person?.id,
        action: "account.created",
        targetType: "account",
        targetId: member?.accountId,
      });
      expect(JSON.stringify(entries)).not.toContain("example.org");
      expect(JSON.stringify(entries)).not.toContain("Example logged");
    });

    it("uses our ID prefixes for the tables of the library", async () => {
      const { email } = await signUp("prefixes");
      const person = await userOf(email);
      const [way] = await db
        .select()
        .from(account)
        .where(eq(account.userId, person?.id ?? ""));
      const [open] = await db
        .select()
        .from(session)
        .where(eq(session.userId, person?.id ?? ""));
      expect(way?.id).toMatch(/^aut_[0-9A-Za-z]{24}$/);
      expect(open?.id).toMatch(/^ses_[0-9A-Za-z]{24}$/);
    });

    it("stores a hash and never the password", async () => {
      const { email } = await signUp("hashed");
      const person = await userOf(email);
      const [way] = await db
        .select()
        .from(account)
        .where(eq(account.userId, person?.id ?? ""));
      expect(way?.providerId).toBe("credential");
      expect(way?.password).toBeTruthy();
      expect(way?.password).not.toContain(PASSWORD);
    });

    it("gives the cookie the flags that keep it from a page script and from other sites", async () => {
      const { response } = await signUp("flags");
      const lines = response.headers.getSetCookie();
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).toMatch(/HttpOnly/i);
        expect(line).toMatch(/Secure/i);
        expect(line).toMatch(/SameSite=Lax/i);
        expect(line).toMatch(/Path=\//i);
      }
      expect(lines.some((line) => line.startsWith("__Secure-auth."))).toBe(true);
    });

    it("refuses a password that is too short or too long", async () => {
      for (const password of ["short", "a".repeat(11), "a".repeat(129)]) {
        const email = `refused-${run}-${++counter}@example.org`;
        emails.push(email);
        const response = await post("/sign-up/email", { name: "Example", email, password });
        expect(response.status, password.length.toString()).toBe(400);
        expect(await userOf(email)).toBeUndefined();
      }
    });

    it("takes the shortest and the longest password", async () => {
      for (const password of ["a".repeat(12), "b".repeat(128)]) {
        const { response } = await signUp("limits", password);
        expect(response.status, password.length.toString()).toBe(200);
      }
    });

    it("refuses an address that is not an address, and a body that is not JSON", async () => {
      const bad = await post("/sign-up/email", {
        name: "Example",
        email: "nonsense",
        password: PASSWORD,
      });
      expect(bad.status).toBe(400);
      const response = await auth.handler(
        new Request(`${BASE}/auth/sign-up/email`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: BASE,
            "cf-connecting-ip": freshIp(),
          },
          body: "not json",
        }),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });

    it("does not make a second person, or a second workspace, for the same address", async () => {
      const { email } = await signUp("twice");
      // Only the rows of this person. Other tests share the database and make accounts too.
      const person = await userOf(email);
      const rowsOf = () =>
        db
          .select()
          .from(members)
          .where(eq(members.userId, person?.id ?? ""));
      const before = await rowsOf();
      const again = await post("/sign-up/email", { name: "Example", email, password: PASSWORD });
      expect(again.status).toBeGreaterThanOrEqual(400);
      expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(1);
      expect(before).toHaveLength(1);
      expect(await rowsOf()).toEqual(before);
    });

    it("takes an address in capitals as the same address", async () => {
      const { email } = await signUp("capitals");
      const again = await post("/sign-up/email", {
        name: "Example",
        email: email.toUpperCase(),
        password: PASSWORD,
      });
      expect(again.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe("sign in", () => {
    it("signs in with the right password and gives a cookie", async () => {
      const { email } = await signUp("signin");
      const response = await post("/sign-in/email", { email, password: PASSWORD });
      expect(response.status).toBe(200);
      expect(cookieOf(response)).not.toBe("");
    });

    it("refuses a wrong password and an unknown address with the same status", async () => {
      const { email } = await signUp("wrong");
      const wrong = await post("/sign-in/email", { email, password: "not the password at all" });
      const unknown = await post("/sign-in/email", {
        email: `nobody-${run}@example.org`,
        password: PASSWORD,
      });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(await wrong.text()).toBe(await unknown.text());
      expect(cookieOf(wrong)).toBe("");
    });

    it("slows down guessing: the sixth try from one address in a minute is refused with 429", async () => {
      const { email } = await signUp("guess");
      const ip = freshIp();
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) {
        const response = await auth.handler(
          new Request(`${BASE}/auth/sign-in/email`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
            body: JSON.stringify({ email, password: `wrong password number ${i}` }),
          }),
        );
        statuses.push(response.status);
      }
      expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
      expect(statuses[5]).toBe(429);
      expect(statuses[6]).toBe(429);
      // Even the right password is refused while the limit holds.
      const right = await auth.handler(
        new Request(`${BASE}/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
          body: JSON.stringify({ email, password: PASSWORD }),
        }),
      );
      expect(right.status).toBe(429);
      const [row] = await db
        .select()
        .from(rateLimit)
        .where(sql`${rateLimit.key} like ${`${ip}%`}`);
      expect(row?.id).toMatch(/^rlm_[0-9A-Za-z]{24}$/);
    });

    it("counts each address alone", async () => {
      const { email } = await signUp("alone");
      const busy = freshIp();
      for (let i = 0; i < 6; i++) {
        await auth.handler(
          new Request(`${BASE}/auth/sign-in/email`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": busy },
            body: JSON.stringify({ email, password: `wrong password number ${i}` }),
          }),
        );
      }
      const other = await post("/sign-in/email", { email, password: PASSWORD });
      expect(other.status).toBe(200);
    });
  });

  describe("who is calling", () => {
    it("knows the person, the workspace and the role from the cookie", async () => {
      const { email, cookie } = await signUp("who");
      const person = await userOf(email);
      const [member] = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      const result = await personFromRequest(auth, db, request(cookie), trusted);
      expect(result).toEqual({
        ok: true,
        person: { kind: "person", accountId: member?.accountId, userId: person?.id, role: "owner" },
        user: { id: person?.id, name: "Example who", email },
      });
    });

    it("says not_signed_in with no cookie, a bad cookie and a cookie of a person who signed out", async () => {
      const { cookie } = await signUp("out");
      expect(await personFromRequest(auth, db, request(""), trusted)).toEqual({
        ok: false,
        reason: "not_signed_in",
      });
      expect(
        await personFromRequest(auth, db, request("__Secure-auth.session_token=nonsense"), trusted),
      ).toEqual({
        ok: false,
        reason: "not_signed_in",
      });
      const out = await auth.handler(
        new Request(`${BASE}/auth/sign-out`, {
          method: "POST",
          headers: {
            cookie,
            origin: BASE,
            "content-type": "application/json",
            "cf-connecting-ip": freshIp(),
          },
          body: "{}",
        }),
      );
      expect(out.status).toBe(200);
      expect(await personFromRequest(auth, db, request(cookie), trusted)).toEqual({
        ok: false,
        reason: "not_signed_in",
      });
    });

    it("lets a call that only reads come from anywhere", async () => {
      const { cookie } = await signUp("reads");
      for (const origin of [undefined, "https://evil.example.test"]) {
        const result = await personFromRequest(
          auth,
          db,
          request(cookie, "GET", origin === undefined ? {} : { origin }),
          trusted,
        );
        expect(result.ok, String(origin)).toBe(true);
      }
    });

    it("lets a call that changes something come only from a trusted address", async () => {
      const { cookie } = await signUp("origin");
      for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
        for (const [origin, ok] of [
          [BASE, true],
          [APP, true],
          ["https://evil.example.test", false],
          [`${APP}.evil.example.test`, false],
          ["null", false],
          [undefined, false],
        ] as const) {
          const result = await personFromRequest(
            auth,
            db,
            request(cookie, method, origin === undefined ? {} : { origin }),
            trusted,
          );
          expect(result.ok, `${method} ${String(origin)}`).toBe(ok);
          if (!result.ok) expect(result.reason).toBe("invalid_origin");
        }
      }
    });

    it("checks the origin before it reads the cookie", async () => {
      const result = await personFromRequest(auth, db, request("", "POST"), trusted);
      expect(result).toEqual({ ok: false, reason: "invalid_origin" });
    });

    it("takes the role from the members table, so a change there is seen at once", async () => {
      const { email, cookie } = await signUp("role");
      const person = await userOf(email);
      await db
        .update(members)
        .set({ role: "marketer" })
        .where(eq(members.userId, person?.id ?? ""));
      const result = await personFromRequest(auth, db, request(cookie), trusted);
      expect(result).toMatchObject({ ok: true, person: { role: "marketer" } });
    });

    it("takes the oldest workspace of a person who has two", async () => {
      const { email, cookie } = await signUp("two");
      const person = await userOf(email);
      const [first] = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      const [other] = await db.insert(accounts).values({ name: "Example other" }).returning();
      await db
        .insert(members)
        .values({ accountId: other?.id ?? "", userId: person?.id ?? "", role: "admin" });
      const result = await personFromRequest(auth, db, request(cookie), trusted);
      expect(result).toMatchObject({
        ok: true,
        person: { accountId: first?.accountId, role: "owner" },
      });
      await db.delete(members).where(eq(members.accountId, other?.id ?? ""));
      await db.delete(accounts).where(eq(accounts.id, other?.id ?? ""));
    });

    it("never gives one person the workspace of another", async () => {
      const a = await signUp("alice");
      const b = await signUp("bob");
      const ra = await personFromRequest(auth, db, request(a.cookie), trusted);
      const rb = await personFromRequest(auth, db, request(b.cookie), trusted);
      if (!ra.ok || !rb.ok) throw new Error("Both should be signed in.");
      expect(ra.person.accountId).not.toBe(rb.person.accountId);
      expect(ra.person.userId).not.toBe(rb.person.userId);
    });

    it("repairs a sign-up that stopped before its workspace was made", async () => {
      const { email, cookie } = await signUp("repair");
      const person = await userOf(email);
      const [member] = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      await db.delete(members).where(eq(members.userId, person?.id ?? ""));
      await db
        .delete(activityLogEntries)
        .where(eq(activityLogEntries.accountId, member?.accountId ?? ""));
      await db.delete(accounts).where(eq(accounts.id, member?.accountId ?? ""));
      const result = await personFromRequest(auth, db, request(cookie), trusted);
      expect(result).toMatchObject({ ok: true, person: { role: "owner" } });
      const rows = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      expect(rows).toHaveLength(1);
    });
  });

  describe("ensureWorkspace", () => {
    it("makes one workspace, even when it is called many times at once", async () => {
      const { email } = await signUp("lock");
      const person = await userOf(email);
      const [member] = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          ensureWorkspace(db, { id: person?.id ?? "", name: "Example" }),
        ),
      );
      expect(new Set(results.map((r) => r.accountId))).toEqual(new Set([member?.accountId]));
      expect(results.every((r) => r.created === false)).toBe(true);
    });
  });

  describe("ensureWorkspace with no workspace yet", () => {
    it("makes exactly one workspace and one log entry when many calls come at once", async () => {
      const { email } = await signUp("race");
      const person = await userOf(email);
      const [first] = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      await db.delete(members).where(eq(members.userId, person?.id ?? ""));
      await db
        .delete(activityLogEntries)
        .where(eq(activityLogEntries.accountId, first?.accountId ?? ""));
      await db.delete(accounts).where(eq(accounts.id, first?.accountId ?? ""));
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          ensureWorkspace(db, { id: person?.id ?? "", name: "Example" }),
        ),
      );
      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(new Set(results.map((r) => r.accountId)).size).toBe(1);
      const rows = await db
        .select()
        .from(members)
        .where(eq(members.userId, person?.id ?? ""));
      expect(rows).toHaveLength(1);
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, rows[0]?.accountId ?? ""));
      expect(entries).toHaveLength(1);
    });
  });

  describe("routes that need an email", () => {
    it("have no way to send one, so a reset by email gives an error and sends nothing", async () => {
      const { email } = await signUp("reset");
      const response = await post("/request-password-reset", { email, redirectTo: `${APP}/reset` });
      expect(response.status).toBeGreaterThanOrEqual(400);
    });
  });
});
