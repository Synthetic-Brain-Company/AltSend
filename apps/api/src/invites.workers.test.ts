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
  memberInvites,
  members,
  messages,
  rateLimit,
  session,
  sql,
  streamPauses,
  suppressions,
  user,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// Team invites in the real Cloudflare runtime (D-153): an owner invites, the email is saved as
// system mail and queued, the person signs up with the same address, accepts, and then picks the
// account with X-Account-Id. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const APP = "https://app.example.test";
const BASE = "https://api.example.test";
const ACCEPT = "https://app.example.test/accept-invite";
const PASSWORD = "correct horse battery";
const SIGN_IN = {
  BETTER_AUTH_SECRET: "i".repeat(40),
  AUTH_BASE_URL: BASE,
  AUTH_TRUSTED_ORIGINS: APP,
};

type Job = { accountId: string; messageId: string };

describe("team invites in the Worker", () => {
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
  // This file has its own range of network addresses, for the rate limits of sign-up.
  const ip = () => `100.64.79.${(ipCounter++ % 240) + 1}`;
  let failQueue = false;

  const all = () => ({
    ...SIGN_IN,
    SYSTEM_MAIL_ACCOUNT_ID: systemId,
    SYSTEM_MAIL_FROM: "no-reply@system.example.com",
    INVITE_ACCEPT_URL: ACCEPT,
  });

  function makeEnv(extra: Record<string, string>) {
    return {
      BODIES: env.BODIES,
      HYPERDRIVE: hyperdrive,
      TRANSACTIONAL_QUEUE: {
        send: async (job: Job) => {
          if (failQueue) throw new Error("The queue is down.");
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
    settings: Record<string, string> = all(),
  ) {
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise);
      },
      passThroughException: () => {},
    } as unknown as ExecutionContext;
    const body = init.body === undefined ? undefined : JSON.stringify(init.body);
    const method = init.method ?? "GET";
    const response = await worker.fetch(
      new Request(`${BASE}${path}`, {
        method,
        redirect: "manual",
        headers: {
          ...(body === undefined
            ? {}
            : { "content-type": "application/json", "content-length": String(body.length) }),
          origin: method === "GET" ? APP : path.startsWith("/auth") ? BASE : APP,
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

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;
  const errorOf = (text: string) => (json(text).error ?? {}) as { code?: string; field?: string };

  async function signUp(label: string, given?: string) {
    const email = given ?? `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await call("/auth/sign-up/email", {
      method: "POST",
      body: { name: `Example ${label}`, email, password: PASSWORD },
    });
    expect(response.status, response.text).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const me = json((await call("/v1/me", { headers: { cookie } })).text) as {
      accountId: string;
      userId: string;
    };
    return { email, cookie, accountId: me.accountId, userId: me.userId };
  }

  const invite = (
    cookie: string,
    email: string,
    role = "developer",
    headers: Record<string, string> = {},
    settings?: Record<string, string>,
  ) =>
    call(
      "/v1/team/invites",
      { method: "POST", body: { email, role }, headers: { cookie, ...headers } },
      settings,
    );

  // The message that was queued last, read back the way the pipeline reads it.
  async function lastMail() {
    const job = queued.at(-1);
    if (!job) throw new Error("Nothing was queued.");
    const [row] = await db.select().from(messages).where(eq(messages.id, job.messageId));
    const body = await bodies.get({ accountId: job.accountId, messageId: job.messageId });
    const [contact] = await db
      .select()
      .from(contacts)
      .where(eq(contacts.id, row?.contactId ?? ""));
    const link = /https?:\/\/\S+/.exec(body?.text ?? "")?.[0] ?? "";
    const token = new URL(link).searchParams.get("token") ?? "";
    return { job, row, body, to: contact?.email, link, token };
  }

  const accept = (cookie: string, token: string, headers: Record<string, string> = {}) =>
    call("/v1/invites/accept", {
      method: "POST",
      body: { token },
      headers: { cookie, ...headers },
    });

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.79.%'`);
    const [row] = await db.insert(accounts).values({ name: "Example System Invites" }).returning();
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
        await db.delete(memberInvites).where(inArray(memberInvites.accountId, accountIds));
        await db
          .delete(activityLogEntries)
          .where(inArray(activityLogEntries.accountId, accountIds));
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    if (systemId !== "") {
      await db.delete(messages).where(eq(messages.accountId, systemId));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, systemId));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, systemId));
      await db.delete(suppressions).where(eq(suppressions.accountId, systemId));
      await db.delete(contacts).where(eq(contacts.accountId, systemId));
      await db.delete(domains).where(eq(domains.accountId, systemId));
      await db.delete(accounts).where(eq(accounts.id, systemId));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.79.%'`);
    await close();
  });

  it("saves one email with the link, queues two IDs, and never shows the token in the answer", async () => {
    const owner = await signUp("owner");
    const to = `invitee-${run}-${++counter}@example.org`;
    const before = queued.length;
    const made = await invite(owner.cookie, to, "marketer");
    expect(made.status, made.text).toBe(201);
    expect(json(made.text)).toMatchObject({
      email: to,
      role: "marketer",
      status: "pending",
      created: true,
    });
    expect(queued.length - before).toBe(1);
    const mail = await lastMail();
    expect(Object.keys(mail.job).sort()).toEqual(["accountId", "messageId"]);
    expect(mail.job.accountId).toBe(systemId);
    expect(mail.row).toMatchObject({
      accountId: systemId,
      stream: "transactional",
      status: "queued",
      fromAddress: "no-reply@system.example.com",
      subject: "You are invited to join a team",
    });
    expect(mail.to).toBe(to);
    expect(mail.link.startsWith(`${ACCEPT}?token=`)).toBe(true);
    expect(mail.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mail.body?.text).toContain("7 days");
    // The words hold nothing that a person chose: no account name, no name of the person.
    expect(mail.body?.text).not.toMatch(/Example/);
    expect(made.text).not.toContain(mail.token);
    expect(JSON.stringify(mail.job)).not.toContain(to);
    const listed = await call("/v1/team/invites", { headers: { cookie: owner.cookie } });
    expect(listed.text).not.toContain(mail.token);
  });

  it("goes from invite to sign-up to accept to picking the account with a header", async () => {
    const owner = await signUp("flow-owner");
    const to = `flow-${run}-${++counter}@example.org`;
    expect((await invite(owner.cookie, to, "admin")).status).toBe(201);
    const { token } = await lastMail();

    // The person signs up with the same address: they get their own workspace.
    const person = await signUp("flow", to);
    expect(person.accountId).not.toBe(owner.accountId);

    const joined = await accept(person.cookie, token);
    expect(joined.status, joined.text).toBe(200);
    expect(json(joined.text)).toEqual({ accountId: owner.accountId, role: "admin", joined: true });

    // With no header the person keeps the workspace they had. The answer lists both.
    const me = json((await call("/v1/me", { headers: { cookie: person.cookie } })).text) as {
      accountId: string;
      role: string;
      accounts: Array<{ id: string; role: string }>;
    };
    expect(me.accountId).toBe(person.accountId);
    expect(me.role).toBe("owner");
    expect(me.accounts.map((row) => [row.id, row.role])).toEqual([
      [person.accountId, "owner"],
      [owner.accountId, "admin"],
    ]);

    // With the header they act in the account of the owner, with the role of the invite.
    const picked = json(
      (
        await call("/v1/me", {
          headers: { cookie: person.cookie, "x-account-id": owner.accountId },
        })
      ).text,
    );
    expect(picked).toMatchObject({ accountId: owner.accountId, role: "admin" });
    const seen = await call("/v1/team/members", {
      headers: { cookie: person.cookie, "x-account-id": owner.accountId },
    });
    expect(seen.status, seen.text).toBe(200);
    expect(seen.text).toContain(owner.userId);
    const own = await call("/v1/team/members", { headers: { cookie: person.cookie } });
    expect(own.text).not.toContain(owner.userId);

    // The link works once.
    const again = await accept(person.cookie, token);
    expect(again.status).toBe(404);
    expect(errorOf(again.text).code).toBe("invite_not_found");
  });

  it("answers 404 for an account that is not the person's, and for one that does not exist, the same way", async () => {
    const a = await signUp("pick-a");
    const b = await signUp("pick-b");
    const theirs = await call("/v1/me", {
      headers: { cookie: a.cookie, "x-account-id": b.accountId },
    });
    const missing = await call("/v1/me", {
      headers: { cookie: a.cookie, "x-account-id": `acc_${"z".repeat(24)}` },
    });
    const bad = await call("/v1/me", { headers: { cookie: a.cookie, "x-account-id": "nonsense" } });
    for (const answer of [theirs, missing, bad]) {
      expect(answer.status).toBe(404);
      expect(errorOf(answer.text).code).toBe("not_found");
      expect(answer.text).not.toContain(b.accountId);
    }
    expect(theirs.text).toBe(missing.text);
    expect(bad.text).toBe(missing.text);
  });

  it("does not let a person accept an invite that was made for another address", async () => {
    const owner = await signUp("wrong-owner");
    const to = `right-${run}-${++counter}@example.org`;
    await invite(owner.cookie, to);
    const { token } = await lastMail();
    const other = await signUp("wrong-person");
    const refused = await accept(other.cookie, token);
    expect(refused.status).toBe(404);
    expect(errorOf(refused.text)).toMatchObject({ code: "invite_not_found", field: "token" });
    const rows = await db.select().from(members).where(eq(members.userId, other.userId));
    expect(rows).toHaveLength(1);
  });

  it("makes one invite and one email for one Idempotency-Key", async () => {
    const owner = await signUp("idem");
    const to = `idem-${run}-${++counter}@example.org`;
    const first = await invite(owner.cookie, to, "developer", { "idempotency-key": `k-${run}` });
    const before = queued.length;
    const second = await invite(owner.cookie, to, "developer", { "idempotency-key": `k-${run}` });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(json(second.text)).toMatchObject({ id: json(first.text).id, created: false });
    expect(queued.length).toBe(before);
  });

  it("ends the old link when the same address is invited again", async () => {
    const owner = await signUp("again-owner");
    const to = `again-${run}-${++counter}@example.org`;
    await invite(owner.cookie, to);
    const old = await lastMail();
    await invite(owner.cookie, to);
    const fresh = await lastMail();
    expect(fresh.token).not.toBe(old.token);
    const person = await signUp("again", to);
    expect((await accept(person.cookie, old.token)).status).toBe(404);
    expect((await accept(person.cookie, fresh.token)).status).toBe(200);
  });

  it("can end an invite, and the link stops working", async () => {
    const owner = await signUp("end-owner");
    const to = `end-${run}-${++counter}@example.org`;
    const made = json((await invite(owner.cookie, to)).text) as { id: string };
    const { token } = await lastMail();
    const ended = await call(`/v1/team/invites/${made.id}`, {
      method: "DELETE",
      headers: { cookie: owner.cookie },
    });
    expect(ended.status, ended.text).toBe(200);
    expect(json(ended.text)).toEqual({ id: made.id, revoked: true, changed: true });
    const person = await signUp("end", to);
    expect((await accept(person.cookie, token)).status).toBe(404);
  });

  it("refuses a developer and a marketer, and a key", async () => {
    const owner = await signUp("role-owner");
    const member = await signUp("role-dev");
    await db.update(members).set({ role: "developer" }).where(eq(members.userId, member.userId));
    const refused = await invite(member.cookie, `nope-${run}@example.org`);
    expect(refused.status).toBe(403);
    expect(errorOf(refused.text).code).toBe("missing_role");
    const withKey = await call("/v1/team/invites", {
      method: "POST",
      body: { email: `nope-${run}@example.org`, role: "developer" },
      headers: { authorization: `Bearer sk_test_${"a".repeat(40)}` },
    });
    expect([401, 403]).toContain(withKey.status);
    const rows = await db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.accountId, owner.accountId));
    expect(rows).toHaveLength(0);
  });

  it("refuses a call from a web address that is not trusted, and saves nothing", async () => {
    const owner = await signUp("origin");
    const before = queued.length;
    const made = await invite(owner.cookie, `evil-${run}@example.org`, "developer", {
      origin: "https://evil.example.test",
    });
    expect(made.status).toBe(403);
    expect(errorOf(made.text).code).toBe("invalid_origin");
    expect(queued.length).toBe(before);
  });

  describe("when invites are not set up", () => {
    it("answers server_misconfigured and saves no invite, with no link, no system mail or a bad link", async () => {
      const owner = await signUp("off");
      const without = (...names: string[]) => {
        const settings: Record<string, string> = { ...all() };
        for (const name of names) delete settings[name];
        return settings;
      };
      const cases: Array<[string, Record<string, string>]> = [
        ["no link", without("INVITE_ACCEPT_URL")],
        ["no system mail", without("SYSTEM_MAIL_ACCOUNT_ID", "SYSTEM_MAIL_FROM")],
        ["link not https", { ...all(), INVITE_ACCEPT_URL: "http://app.example.test/accept" }],
        ["limit not a number", { ...all(), TEAM_INVITES_PER_DAY: "many" }],
      ];
      for (const [label, settings] of cases) {
        const before = queued.length;
        const made = await invite(
          owner.cookie,
          `off-${run}@example.org`,
          "developer",
          {},
          settings,
        );
        expect(made.status, label).toBe(500);
        expect(errorOf(made.text).code, label).toBe("server_misconfigured");
        expect(made.text, label).not.toContain("SYSTEM_MAIL");
        expect(queued.length, label).toBe(before);
      }
      const rows = await db
        .select()
        .from(memberInvites)
        .where(eq(memberInvites.accountId, owner.accountId));
      expect(rows).toHaveLength(0);
    });

    it("lets a link on localhost use http", async () => {
      const owner = await signUp("local");
      const made = await invite(
        owner.cookie,
        `local-${run}@example.org`,
        "developer",
        {},
        {
          ...all(),
          INVITE_ACCEPT_URL: "http://localhost:5173/accept-invite",
        },
      );
      expect(made.status, made.text).toBe(201);
      expect((await lastMail()).link.startsWith("http://localhost:5173/accept-invite?token=")).toBe(
        true,
      );
    });
  });

  it("stops at the daily limit from the setting", async () => {
    const owner = await signUp("limit");
    const settings = { ...all(), TEAM_INVITES_PER_DAY: "2" };
    for (let i = 0; i < 2; i++) {
      const made = await invite(
        owner.cookie,
        `lim${i}-${run}@example.org`,
        "developer",
        {},
        settings,
      );
      expect(made.status, made.text).toBe(201);
    }
    const before = queued.length;
    const third = await invite(owner.cookie, `lim3-${run}@example.org`, "developer", {}, settings);
    expect(third.status).toBe(429);
    expect(errorOf(third.text).code).toBe("too_many_invites");
    expect(queued.length).toBe(before);
  });

  it("ends the invite and says recipient_suppressed when the address cannot get mail", async () => {
    const owner = await signUp("suppressed");
    const to = `blocked-${run}-${++counter}@example.org`;
    await db.insert(suppressions).values({ accountId: systemId, email: to, reason: "bounce" });
    const before = queued.length;
    const made = await invite(owner.cookie, to);
    expect(made.status, made.text).toBe(422);
    expect(errorOf(made.text)).toMatchObject({ code: "recipient_suppressed", field: "email" });
    expect(queued.length).toBe(before);
    const rows = await db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.accountId, owner.accountId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revokedAt).not.toBeNull();
  });

  it("keeps the invite when only the queue fails, because the sweep job sends the saved email", async () => {
    const owner = await signUp("queue-down");
    const to = `down-${run}-${++counter}@example.org`;
    failQueue = true;
    try {
      const made = await invite(owner.cookie, to);
      expect(made.status, made.text).toBe(201);
    } finally {
      failQueue = false;
    }
    const [mail] = await db
      .select()
      .from(messages)
      .where(eq(messages.accountId, systemId))
      .orderBy(sql`${messages.createdAt} desc`)
      .limit(1);
    expect(mail?.status).toBe("queued");
    const rows = await db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.accountId, owner.accountId));
    expect(rows[0]?.revokedAt).toBeNull();
  });
});
