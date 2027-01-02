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
  verification,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AuthMail, createAuth } from "./create-auth.js";

// Reset of a password by email, and the check of an email address (D-152), against a real
// Postgres and through the same handler that the Worker uses. The mail is a stand-in that keeps
// what it was asked to send. Needs a migrated database: set DATABASE_URL (see `pnpm test:db`).
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const BASE = "https://api.example.test";
const APP = "https://app.example.test";
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "another fine long phrase";

type Sent = { to: string; link: string; kind: "reset" | "check" };

describe("email from sign-in", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const emails: string[] = [];
  const ips: string[] = [];
  let counter = 0;
  let ipCounter = 1;
  const freshIp = () => {
    const ip = `198.19.0.${(ipCounter++ % 200) + 1}`;
    ips.push(ip);
    return ip;
  };

  const sent: Sent[] = [];
  const mail: AuthMail = {
    sendPasswordReset: async (input) => {
      sent.push({ ...input, kind: "reset" });
    },
    sendEmailCheck: async (input) => {
      sent.push({ ...input, kind: "check" });
    },
  };
  const config = { secret: "s".repeat(40), baseUrl: BASE, trustedOrigins: [BASE, APP] };
  const withMail = createAuth({ db, config, mail });
  const withCheck = createAuth({ db, config: { ...config, requireEmailCheck: true }, mail });
  const noMail = createAuth({ db, config });

  const post = (
    auth: { handler: (request: Request) => Promise<Response> },
    path: string,
    body: unknown,
    ip = freshIp(),
    headers: Record<string, string> = {},
  ) =>
    auth.handler(
      new Request(`${BASE}/auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: BASE,
          "cf-connecting-ip": ip,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );

  const cookieOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");

  async function signUp(auth: typeof withMail, label: string) {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await post(auth, "/sign-up/email", {
      name: `Example ${label}`,
      email,
      password: PASSWORD,
    });
    return { email, response };
  }

  const signIn = (auth: typeof withMail, email: string, password: string) =>
    post(auth, "/sign-in/email", { email, password });

  const lastTo = (email: string, kind: Sent["kind"]) =>
    [...sent].reverse().find((item) => item.to === email && item.kind === kind);

  // Follows the link of the email the way a browser does, and gives the token it lands on.
  async function openResetLink(link: string, auth = withMail) {
    const response = await auth.handler(new Request(link, { headers: { origin: APP } }));
    const place = response.headers.get("location") ?? "";
    return { response, place, token: new URL(place, APP).searchParams.get("token") };
  }

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '198.19.0.%'`);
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
      await db.delete(verification).where(inArray(verification.value, userIds));
      await db.delete(verification).where(inArray(verification.identifier, emails));
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    for (const ip of ips) await db.delete(rateLimit).where(sql`${rateLimit.key} like ${`${ip}%`}`);
    await close();
  });

  describe("reset of a password", () => {
    it("sends one email with a link to a person who exists, and gives a plain answer", async () => {
      const { email } = await signUp(withMail, "reset-one");
      const response = await post(withMail, "/request-password-reset", {
        email,
        redirectTo: `${APP}/reset`,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: true });
      const item = lastTo(email, "reset");
      expect(item).toBeDefined();
      expect(item?.link.startsWith(`${BASE}/auth/reset-password/`)).toBe(true);
    });

    it("gives the same answer for an address that is not ours, and sends nothing", async () => {
      const { email } = await signUp(withMail, "reset-same");
      const before = sent.length;
      const known = await post(withMail, "/request-password-reset", {
        email,
        redirectTo: `${APP}/reset`,
      });
      const unknown = await post(withMail, "/request-password-reset", {
        email: `nobody-${run}@example.org`,
        redirectTo: `${APP}/reset`,
      });
      expect(unknown.status).toBe(known.status);
      expect(await unknown.json()).toEqual(await known.json());
      expect(sent.length - before).toBe(1);
      expect(sent.some((item) => item.to === `nobody-${run}@example.org`)).toBe(false);
    });

    it("refuses a redirect to a site that is not ours", async () => {
      const { email } = await signUp(withMail, "reset-origin");
      const before = sent.length;
      const response = await post(withMail, "/request-password-reset", {
        email,
        redirectTo: "https://evil.example.net/reset",
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(sent.length).toBe(before);
    });

    it("sends the person on to the dashboard with a token, and the token sets a new password", async () => {
      const { email } = await signUp(withMail, "reset-full");
      await post(withMail, "/request-password-reset", { email, redirectTo: `${APP}/reset` });
      const { response, place, token } = await openResetLink(lastTo(email, "reset")?.link ?? "");
      expect(response.status).toBe(302);
      expect(place.startsWith(`${APP}/reset`)).toBe(true);
      expect(token).not.toBeNull();
      const done = await post(withMail, "/reset-password", { newPassword: NEW_PASSWORD, token });
      expect(done.status).toBe(200);
      expect((await signIn(withMail, email, PASSWORD)).status).toBe(401);
      expect((await signIn(withMail, email, NEW_PASSWORD)).status).toBe(200);
    });

    it("works once: the same token does not work a second time", async () => {
      const { email } = await signUp(withMail, "reset-once");
      await post(withMail, "/request-password-reset", { email, redirectTo: `${APP}/reset` });
      const { token } = await openResetLink(lastTo(email, "reset")?.link ?? "");
      expect(
        (await post(withMail, "/reset-password", { newPassword: NEW_PASSWORD, token })).status,
      ).toBe(200);
      const again = await post(withMail, "/reset-password", {
        newPassword: "a third long phrase here",
        token,
      });
      expect(again.status).toBeGreaterThanOrEqual(400);
      expect((await signIn(withMail, email, NEW_PASSWORD)).status).toBe(200);
    });

    it("ends every other sign-in of the person", async () => {
      const { email, response } = await signUp(withMail, "reset-revoke");
      const oldCookie = cookieOf(response);
      const seen = (cookie: string) =>
        withMail.handler(
          new Request(`${BASE}/auth/get-session`, { headers: { cookie, origin: BASE } }),
        );
      expect(await (await seen(oldCookie)).json()).not.toBeNull();
      await post(withMail, "/request-password-reset", { email, redirectTo: `${APP}/reset` });
      const { token } = await openResetLink(lastTo(email, "reset")?.link ?? "");
      await post(withMail, "/reset-password", { newPassword: NEW_PASSWORD, token });
      expect(await (await seen(oldCookie)).json()).toBeNull();
    });

    it("refuses a token that is wrong, and a new password that is too short", async () => {
      const bad = await post(withMail, "/reset-password", {
        newPassword: NEW_PASSWORD,
        token: "not-a-real-token",
      });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      const { email } = await signUp(withMail, "reset-short");
      await post(withMail, "/request-password-reset", { email, redirectTo: `${APP}/reset` });
      const { token } = await openResetLink(lastTo(email, "reset")?.link ?? "");
      const short = await post(withMail, "/reset-password", { newPassword: "short", token });
      expect(short.status).toBeGreaterThanOrEqual(400);
      expect((await signIn(withMail, email, PASSWORD)).status).toBe(200);
    });

    it("sends the person to the error address when the link is old or wrong", async () => {
      const place = await openResetLink(
        `${BASE}/auth/reset-password/abcdefabcdefabcdefabcdef?callbackURL=${encodeURIComponent(`${APP}/reset`)}`,
      );
      expect(place.response.status).toBe(302);
      expect(place.place).toContain("error=INVALID_TOKEN");
      expect(place.token).toBeNull();
    });

    it("lets a link work for one hour and not longer", async () => {
      const { email } = await signUp(withMail, "reset-expire");
      await post(withMail, "/request-password-reset", { email, redirectTo: `${APP}/reset` });
      const { token } = await openResetLink(lastTo(email, "reset")?.link ?? "");
      const [row] = await db
        .select()
        .from(verification)
        .where(eq(verification.identifier, `reset-password:${token}`));
      const minutes = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 60000;
      expect(minutes).toBeGreaterThan(55);
      expect(minutes).toBeLessThanOrEqual(60);
      await db
        .update(verification)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(verification.identifier, `reset-password:${token}`));
      const late = await post(withMail, "/reset-password", { newPassword: NEW_PASSWORD, token });
      expect(late.status).toBeGreaterThanOrEqual(400);
      expect((await signIn(withMail, email, PASSWORD)).status).toBe(200);
    });

    it("counts the asks from one address, and stops the sixth in an hour", async () => {
      const { email } = await signUp(withMail, "reset-rate");
      const ip = freshIp();
      const before = sent.length;
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) {
        const response = await post(
          withMail,
          "/request-password-reset",
          { email, redirectTo: `${APP}/reset` },
          ip,
        );
        statuses.push(response.status);
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429]);
      expect(sent.length - before).toBe(5);
    });

    it("has no reset at all when the setup has no mail", async () => {
      const { email } = await signUp(noMail, "reset-off");
      const before = sent.length;
      const response = await post(noMail, "/request-password-reset", {
        email,
        redirectTo: `${APP}/reset`,
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(sent.length).toBe(before);
    });
  });

  describe("a fault in the mail", () => {
    it("does not change the answer, and the log holds no address", async () => {
      const broken = createAuth({
        db,
        config,
        mail: {
          sendPasswordReset: async () => {
            throw new Error("SES is down for ada@example.org");
          },
          sendEmailCheck: async () => {},
        },
      });
      const { email } = await signUp(broken, "fault");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const response = await post(broken, "/request-password-reset", {
          email,
          redirectTo: `${APP}/reset`,
        });
        expect(response.status).toBe(200);
        const lines = log.mock.calls.map((call) => String(call[0]));
        expect(lines.some((line) => line.includes("auth_mail_failed"))).toBe(true);
        expect(lines.join("\n")).not.toContain("example.org");
      } finally {
        log.mockRestore();
      }
    });

    it("runs the mail after the answer when the door says so", async () => {
      const later: Promise<unknown>[] = [];
      let started = false;
      const slow = createAuth({
        db,
        config,
        mail: {
          sendPasswordReset: async () => {
            started = true;
          },
          sendEmailCheck: async () => {},
        },
        runInBackground: (work) => {
          later.push(work);
        },
      });
      const { email } = await signUp(slow, "later");
      await post(slow, "/request-password-reset", { email, redirectTo: `${APP}/reset` });
      expect(later.length).toBeGreaterThan(0);
      await Promise.all(later);
      expect(started).toBe(true);
    });
  });

  describe("check of an email address", () => {
    it("does not sign a new person in, and sends a link", async () => {
      const { email, response } = await signUp(withCheck, "check-new");
      expect(response.status).toBe(200);
      expect(cookieOf(response)).toBe("");
      expect(lastTo(email, "check")).toBeDefined();
    });

    it("refuses sign-in before the check, and sends the link again", async () => {
      const { email } = await signUp(withCheck, "check-refuse");
      const before = sent.filter((item) => item.kind === "check").length;
      const response = await signIn(withCheck, email, PASSWORD);
      expect(response.status).toBe(403);
      expect(cookieOf(response)).toBe("");
      expect(sent.filter((item) => item.kind === "check").length).toBe(before + 1);
    });

    it("signs the person in after they open the link, and then sign-in works", async () => {
      const { email } = await signUp(withCheck, "check-open");
      const link = lastTo(email, "check")?.link ?? "";
      const opened = await withCheck.handler(
        new Request(
          `${link.replace(/callbackURL=[^&]*/, `callbackURL=${encodeURIComponent(`${APP}/welcome`)}`)}`,
          {
            headers: { origin: APP },
          },
        ),
      );
      expect(opened.status).toBe(302);
      expect(opened.headers.get("location")).toBe(`${APP}/welcome`);
      expect(cookieOf(opened)).not.toBe("");
      const [row] = await db.select().from(user).where(eq(user.email, email));
      expect(row?.emailVerified).toBe(true);
      expect((await signIn(withCheck, email, PASSWORD)).status).toBe(200);
    });

    it("refuses a link that was changed", async () => {
      const { email } = await signUp(withCheck, "check-bad");
      const link = lastTo(email, "check")?.link ?? "";
      const broken = link.replace(/token=[^&]*/, "token=abc.def.ghi");
      const opened = await withCheck.handler(new Request(broken, { headers: { origin: APP } }));
      const [row] = await db.select().from(user).where(eq(user.email, email));
      expect(row?.emailVerified).toBe(false);
      expect(cookieOf(opened)).toBe("");
    });

    it("counts the asks for a new link, and stops the sixth in an hour", async () => {
      const { email } = await signUp(withCheck, "check-rate");
      const ip = freshIp();
      const before = sent.length;
      const statuses: number[] = [];
      for (let i = 0; i < 7; i++) {
        const response = await post(
          withCheck,
          "/send-verification-email",
          { email, callbackURL: `${APP}/welcome` },
          ip,
        );
        statuses.push(response.status);
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429]);
      expect(sent.length - before).toBe(5);
    });

    it("leaves the check off when the setting is off", async () => {
      const { email, response } = await signUp(withMail, "check-off");
      expect(cookieOf(response)).not.toBe("");
      expect(lastTo(email, "check")).toBeUndefined();
    });

    it("cannot be turned on with no way to send the email", () => {
      expect(() => createAuth({ db, config: { ...config, requireEmailCheck: true } })).toThrow(
        /system mail/,
      );
    });
  });
});
