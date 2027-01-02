import { env } from "cloudflare:workers";
import { createR2BodyStore } from "@altsend/core";
import {
  account,
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  members,
  messages,
  rateLimit,
  session,
  sql,
  streamPauses,
  user,
  verification,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";

// Mail from sign-in in the real Cloudflare runtime (D-152): a reset of a password and the check of
// an address, saved as system mail, queued, and read back from the body store. Needs a migrated
// Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const APP = "https://app.example.test";
const BASE = "https://api.example.test";
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "another fine long phrase";
const SIGN_IN = {
  BETTER_AUTH_SECRET: "m".repeat(40),
  AUTH_BASE_URL: BASE,
  AUTH_TRUSTED_ORIGINS: APP,
};

type Job = { accountId: string; messageId: string };

describe("mail from sign-in in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const bodies = createR2BodyStore(env.BODIES);
  const run = Math.random().toString(36).slice(2, 10);
  const emails: string[] = [];
  const queued: Job[] = [];
  let systemId = "";
  let counter = 0;
  let ipCounter = 10;
  const ip = () => `203.0.113.${(ipCounter++ % 240) + 1}`;

  const systemSettings = () => ({
    SYSTEM_MAIL_ACCOUNT_ID: systemId,
    SYSTEM_MAIL_FROM: "no-reply@system.example.com",
  });

  function makeEnv(extra: Record<string, string>) {
    return {
      BODIES: env.BODIES,
      HYPERDRIVE: hyperdrive,
      TRANSACTIONAL_QUEUE: {
        send: async (job: Job) => {
          queued.push(job);
        },
      },
      MAX_REQUEST_BYTES: "100000",
      ...extra,
    } as unknown as Parameters<typeof worker.fetch>[1];
  }

  async function call(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
    settings: Record<string, string> = { ...SIGN_IN, ...systemSettings() },
  ) {
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise);
      },
      passThroughException: () => {},
    } as unknown as ExecutionContext;
    const body = init.body === undefined ? undefined : JSON.stringify(init.body);
    const response = await worker.fetch(
      new Request(`${BASE}${path}`, {
        method: init.method ?? "GET",
        redirect: "manual",
        headers: {
          ...(body === undefined
            ? {}
            : { "content-type": "application/json", "content-length": String(body.length) }),
          origin: body === undefined ? APP : BASE,
          "cf-connecting-ip": ip(),
          ...init.headers,
        },
        ...(body === undefined ? {} : { body }),
      }),
      makeEnv(settings),
      ctx,
    );
    const text = await response.text();
    await Promise.all(pending);
    return { status: response.status, headers: response.headers, text };
  }

  const signUp = async (label: string, settings?: Record<string, string>) => {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await call(
      "/auth/sign-up/email",
      { method: "POST", body: { name: `Example ${label}`, email, password: PASSWORD } },
      settings,
    );
    return { email, response };
  };

  const askReset = (email: string, settings?: Record<string, string>) =>
    call(
      "/auth/request-password-reset",
      { method: "POST", body: { email, redirectTo: `${APP}/reset` } },
      settings,
    );

  // The message that was queued last, read back the way the pipeline reads it.
  async function lastMail() {
    const job = queued.at(-1);
    if (!job) throw new Error("Nothing was queued.");
    const [row] = await db.select().from(messages).where(eq(messages.id, job.messageId));
    const body = await bodies.get({ accountId: job.accountId, messageId: job.messageId });
    const link = /https?:\/\/\S+/.exec(body?.text ?? "")?.[0] ?? "";
    return { job, row, body, link };
  }

  const path = (link: string) => link.replace(BASE, "");
  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;
  const cookieOf = (headers: Headers) =>
    headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '203.0.113.%'`);
    const [row] = await db.insert(accounts).values({ name: "Example System Worker" }).returning();
    systemId = row?.id ?? "";
    await db
      .insert(domains)
      .values({ accountId: systemId, name: "system.example.com", status: "verified" });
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
    if (systemId !== "") {
      await db.delete(messages).where(eq(messages.accountId, systemId));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, systemId));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, systemId));
      await db.delete(contacts).where(eq(contacts.accountId, systemId));
      await db.delete(domains).where(eq(domains.accountId, systemId));
      await db.delete(accounts).where(eq(accounts.id, systemId));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '203.0.113.%'`);
    await close();
  });

  describe("reset of a password", () => {
    it("saves one email in the system account and puts only two IDs on the queue", async () => {
      const { email } = await signUp("w-queue");
      const before = queued.length;
      const answer = await askReset(email);
      expect(answer.status, answer.text).toBe(200);
      expect(queued.length - before).toBe(1);
      const { job, row, body, link } = await lastMail();
      expect(Object.keys(job).sort()).toEqual(["accountId", "messageId"]);
      expect(job.accountId).toBe(systemId);
      expect(row).toMatchObject({
        accountId: systemId,
        stream: "transactional",
        status: "queued",
        fromAddress: "no-reply@system.example.com",
        subject: "Reset your password",
      });
      expect(link.startsWith(`${BASE}/auth/reset-password/`)).toBe(true);
      expect(body?.text).toContain("one hour");
      expect(JSON.stringify(job)).not.toContain(email);
    });

    it("gives the same answer for a stranger, and queues nothing", async () => {
      const { email } = await signUp("w-same");
      const known = await askReset(email);
      const before = queued.length;
      const unknown = await askReset(`nobody-${run}@example.org`);
      expect(unknown.status).toBe(known.status);
      expect(unknown.text).toBe(known.text);
      expect(queued.length).toBe(before);
    });

    it("lets a person choose a new password with the link, end to end", async () => {
      const { email } = await signUp("w-full");
      await askReset(email);
      const { link } = await lastMail();
      const opened = await call(path(link));
      expect(opened.status).toBe(302);
      const place = new URL(opened.headers.get("location") ?? "", APP);
      expect(place.origin + place.pathname).toBe(`${APP}/reset`);
      const token = place.searchParams.get("token");
      expect(token).not.toBeNull();
      const done = await call("/auth/reset-password", {
        method: "POST",
        body: { newPassword: NEW_PASSWORD, token },
      });
      expect(done.status, done.text).toBe(200);
      const old = await call("/auth/sign-in/email", {
        method: "POST",
        body: { email, password: PASSWORD },
      });
      expect(old.status).toBe(401);
      const fresh = await call("/auth/sign-in/email", {
        method: "POST",
        body: { email, password: NEW_PASSWORD },
      });
      expect(fresh.status, fresh.text).toBe(200);
      expect(cookieOf(fresh.headers)).not.toBe("");
    });

    it("gives the same answer when the system stream is paused, and logs no address", async () => {
      const { email } = await signUp("w-paused");
      await db
        .insert(streamPauses)
        .values({ accountId: systemId, stream: "transactional", reason: "complaint_rate" });
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const before = queued.length;
        const answer = await askReset(email);
        expect(answer.status).toBe(200);
        expect(json(answer.text)).toMatchObject({ status: true });
        expect(queued.length).toBe(before);
        const lines = log.mock.calls.map((item) => String(item[0])).join("\n");
        expect(lines).toContain("auth_mail_failed");
        expect(lines).not.toContain(email);
        expect(lines).not.toContain("example.org");
      } finally {
        log.mockRestore();
        await db.delete(streamPauses).where(eq(streamPauses.accountId, systemId));
      }
    });

    it("has no reset route when system mail is not set", async () => {
      const { email } = await signUp("w-off", SIGN_IN);
      const before = queued.length;
      const answer = await askReset(email, SIGN_IN);
      expect(answer.status).toBe(404);
      const link = await call("/auth/reset-password/abcdefghijklmnopqrstuvwx", {}, SIGN_IN);
      expect(link.status).toBe(404);
      expect(queued.length).toBe(before);
    });
  });

  describe("settings", () => {
    it("answers 500 for one system mail setting without the other, and shows no value", async () => {
      const answer = await call(
        "/auth/sign-in/email",
        { method: "POST", body: { email: "a@example.org", password: PASSWORD } },
        { ...SIGN_IN, SYSTEM_MAIL_ACCOUNT_ID: systemId },
      );
      expect(answer.status).toBe(500);
      expect(json(answer.text)).toMatchObject({ error: { code: "server_misconfigured" } });
      expect(answer.text).not.toContain(systemId);
    });

    it("answers 500 for a bad account ID, and does not stop /v1 for a key", async () => {
      const bad = await call(
        "/auth/sign-in/email",
        { method: "POST", body: { email: "a@example.org", password: PASSWORD } },
        {
          ...SIGN_IN,
          SYSTEM_MAIL_ACCOUNT_ID: "nope",
          SYSTEM_MAIL_FROM: "no-reply@system.example.com",
        },
      );
      expect(bad.status).toBe(500);
      const v1 = await call("/v1/me", {}, { ...SIGN_IN, SYSTEM_MAIL_ACCOUNT_ID: "nope" });
      expect(v1.status).not.toBe(500);
    });

    it("answers 500 when the email check is on and there is no system mail", async () => {
      const answer = await call(
        "/auth/sign-up/email",
        {
          method: "POST",
          body: { name: "Example", email: `x-${run}@example.org`, password: PASSWORD },
        },
        { ...SIGN_IN, AUTH_REQUIRE_EMAIL_CHECK: "true" },
      );
      expect(answer.status).toBe(500);
      expect(json(answer.text)).toMatchObject({ error: { code: "server_misconfigured" } });
    });
  });

  describe("a setup with mail and with the check off", () => {
    it("has no route for the check, and a sign-up signs the person in with no email", async () => {
      const settings = { ...SIGN_IN, ...systemSettings() };
      const before = queued.length;
      const { response } = await signUp("w-nocheck", settings);
      expect(response.status, response.text).toBe(200);
      expect(cookieOf(response.headers)).not.toBe("");
      expect(queued.length).toBe(before);
      const opened = await call(
        `/auth/verify-email?token=abc&callbackURL=${encodeURIComponent(`${APP}/welcome`)}`,
        {},
        settings,
      );
      expect(opened.status).toBe(404);
      const again = await call(
        "/auth/send-verification-email",
        { method: "POST", body: { email: `x-${run}@example.org`, callbackURL: `${APP}/welcome` } },
        settings,
      );
      expect(again.status).toBe(404);
    });

    it("says false for the check when the setting is the word false", async () => {
      const settings = { ...SIGN_IN, ...systemSettings(), AUTH_REQUIRE_EMAIL_CHECK: "false" };
      const { response } = await signUp("w-false", settings);
      expect(cookieOf(response.headers)).not.toBe("");
      const again = await call(
        "/auth/send-verification-email",
        { method: "POST", body: { email: `y-${run}@example.org`, callbackURL: `${APP}/welcome` } },
        settings,
      );
      expect(again.status).toBe(404);
    });
  });

  describe("check of an email address", () => {
    const CHECK = () => ({ ...SIGN_IN, ...systemSettings(), AUTH_REQUIRE_EMAIL_CHECK: "true" });

    it("lets a person route work with the cookie while the check is on", async () => {
      const { email, response } = await signUp("w-check-me", CHECK());
      expect(response.status, response.text).toBe(200);
      await call(path((await lastMail()).link), {}, CHECK());
      const signedIn = await call(
        "/auth/sign-in/email",
        { method: "POST", body: { email, password: PASSWORD } },
        CHECK(),
      );
      const cookie = cookieOf(signedIn.headers);
      expect(cookie).not.toBe("");
      const me = await call("/v1/me", { headers: { cookie } }, CHECK());
      expect(me.status, me.text).toBe(200);
      expect(json(me.text)).toMatchObject({ email });
    });

    it("sends the link, refuses sign-in first, and signs in after the link", async () => {
      const before = queued.length;
      const { email, response } = await signUp("w-check", CHECK());
      expect(response.status, response.text).toBe(200);
      expect(cookieOf(response.headers)).toBe("");
      expect(queued.length - before).toBe(1);
      const { row, link } = await lastMail();
      expect(row?.subject).toBe("Confirm your email address");
      const refused = await call(
        "/auth/sign-in/email",
        { method: "POST", body: { email, password: PASSWORD } },
        CHECK(),
      );
      expect(refused.status).toBe(401);
      expect(json(refused.text)).toMatchObject({ error: { code: "invalid_credentials" } });
      const opened = await call(path(link), {}, CHECK());
      expect(opened.status).toBe(302);
      expect(cookieOf(opened.headers)).not.toBe("");
      const again = await call(
        "/auth/sign-in/email",
        { method: "POST", body: { email, password: PASSWORD } },
        CHECK(),
      );
      expect(again.status, again.text).toBe(200);
    });
  });
});
