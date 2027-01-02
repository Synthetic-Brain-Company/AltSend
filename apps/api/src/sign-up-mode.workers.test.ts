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
  user,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// Invite-only sign-up in the real Cloudflare runtime (D-154): the setting AUTH_SIGN_UP, an owner's
// invite through the API, and the new person signing up and accepting. Needs a migrated Postgres:
// set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const APP = "https://app.example.test";
const BASE = "https://api.example.test";
const PASSWORD = "correct horse battery";

describe("sign-up by invite only, in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const emails: string[] = [];
  let systemId = "";
  let counter = 0;
  let ipCounter = 10;
  // This file has its own range of network addresses, for the rate limits of sign-up.
  const ip = () => `100.64.82.${(ipCounter++ % 240) + 1}`;

  const base = {
    BETTER_AUTH_SECRET: "u".repeat(40),
    AUTH_BASE_URL: BASE,
    AUTH_TRUSTED_ORIGINS: APP,
  };
  const everything = (mode?: string) => ({
    ...base,
    SYSTEM_MAIL_ACCOUNT_ID: systemId,
    SYSTEM_MAIL_FROM: "no-reply@system.example.com",
    INVITE_ACCEPT_URL: "https://app.example.test/accept-invite",
    ...(mode === undefined ? {} : { AUTH_SIGN_UP: mode }),
  });

  function makeEnv(extra: Record<string, string>) {
    return {
      BODIES: env.BODIES,
      HYPERDRIVE: hyperdrive,
      TRANSACTIONAL_QUEUE: { send: async () => {} },
      MAX_REQUEST_BYTES: "100000",
      ...extra,
    } as unknown as Parameters<typeof worker.fetch>[1];
  }

  async function call(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> },
    settings: Record<string, string>,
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
        headers: {
          ...(body === undefined
            ? {}
            : { "content-type": "application/json", "content-length": String(body.length) }),
          origin: path.startsWith("/auth") ? BASE : APP,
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
  const errorOf = (text: string) => (json(text).error ?? {}) as { code?: string; message?: string };
  const signUp = (email: string, settings: Record<string, string>) => {
    emails.push(email);
    return call(
      "/auth/sign-up/email",
      { method: "POST", body: { name: "Example person", email, password: PASSWORD } },
      settings,
    );
  };
  const userCount = async (email: string) =>
    (await db.select().from(user).where(eq(user.email, email))).length;

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.82.%'`);
    const [row] = await db.insert(accounts).values({ name: "Example System SignUp" }).returning();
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
      await db.delete(contacts).where(eq(contacts.accountId, systemId));
      await db.delete(domains).where(eq(domains.accountId, systemId));
      await db.delete(accounts).where(eq(accounts.id, systemId));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.82.%'`);
    await close();
  });

  it("lets anyone sign up when the setting is not set, and when it says open", async () => {
    for (const mode of [undefined, "open"]) {
      const email = `open-${run}-${++counter}@example.org`;
      const made = await signUp(email, everything(mode));
      expect(made.status, String(mode)).toBe(200);
      expect(await userCount(email)).toBe(1);
    }
  });

  it("refuses a sign-up with no invite as 403 sign_up_closed, and makes no person", async () => {
    const email = `closed-${run}-${++counter}@example.org`;
    const made = await signUp(email, everything("invite_only"));
    expect(made.status, made.text).toBe(403);
    expect(errorOf(made.text).code).toBe("sign_up_closed");
    expect(errorOf(made.text).message).toContain("invite");
    expect(await userCount(email)).toBe(0);
  });

  it("goes from an owner's invite to sign-up to accept, with the mode invite_only", async () => {
    // The owner signs up while sign-up is open.
    const ownerEmail = `owner-${run}-${++counter}@example.org`;
    const made = await signUp(ownerEmail, everything());
    expect(made.status, made.text).toBe(200);
    const cookie = made.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const me = json(
      (await call("/v1/me", { headers: { cookie } }, everything("invite_only"))).text,
    );
    const owner = me as { accountId: string };

    // Now sign-up is by invite only. The owner invites an address.
    const guest = `guest-${run}-${++counter}@example.org`;
    const before = await signUp(guest, everything("invite_only"));
    expect(before.status).toBe(403);
    const invited = await call(
      "/v1/team/invites",
      { method: "POST", body: { email: guest, role: "marketer" }, headers: { cookie } },
      everything("invite_only"),
    );
    expect(invited.status, invited.text).toBe(201);
    const after = await signUp(guest, everything("invite_only"));
    expect(after.status, after.text).toBe(200);
    const guestCookie = after.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");

    // The invite is still open after the sign-up, and the person can accept it. The token is in
    // the saved email, so the test reads the body the way the pipeline does.
    const [mail] = await db
      .select()
      .from(messages)
      .where(eq(messages.accountId, systemId))
      .orderBy(sql`${messages.createdAt} desc`)
      .limit(1);
    expect(mail?.subject).toBe("You are invited to join a team");
    const body = await createR2BodyStore(env.BODIES).get({
      accountId: systemId,
      messageId: mail?.id ?? "",
    });
    const link = /https?:\/\/\S+/.exec(body?.text ?? "")?.[0] ?? "";
    const token = new URL(link).searchParams.get("token") ?? "";
    expect(token).not.toBe("");
    const accepted = await call(
      "/v1/invites/accept",
      { method: "POST", body: { token }, headers: { cookie: guestCookie } },
      everything("invite_only"),
    );
    expect(accepted.status, accepted.text).toBe(200);
    expect(json(accepted.text)).toEqual({
      accountId: owner.accountId,
      role: "marketer",
      joined: true,
    });
  });

  it("answers server_misconfigured for a bad value, and does not fall back to open", async () => {
    const email = `bad-${run}-${++counter}@example.org`;
    const made = await signUp(email, everything("closed"));
    expect(made.status).toBe(500);
    expect(errorOf(made.text).code).toBe("server_misconfigured");
    expect(made.text).not.toContain("closed");
    expect(await userCount(email)).toBe(0);
  });
});
