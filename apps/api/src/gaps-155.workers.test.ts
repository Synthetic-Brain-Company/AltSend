import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  account,
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  approvalRequests,
  contacts,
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
import worker from "./index.js";

// Two small gaps in the real Cloudflare runtime (D-155): a signed-in person takes back their own
// approval request with the cookie, and a repeat of "make a key" with the same Idempotency-Key
// makes no second key. The Worker, the sign-in library, core and a real Postgres through a
// Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const APP = "https://app.example.test";
const BASE = "https://api.example.test";
const SETTINGS = {
  BETTER_AUTH_SECRET: "p".repeat(40),
  AUTH_BASE_URL: BASE,
  AUTH_TRUSTED_ORIGINS: APP,
};
const PASSWORD = "correct horse battery";

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("These routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
    ...SETTINGS,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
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
      headers: {
        ...(body === undefined
          ? {}
          : { "content-type": "application/json", "content-length": String(body.length) }),
        ...init.headers,
      },
      ...(body === undefined ? {} : { body }),
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;
const cookieOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");

describe("person withdraw and the key Idempotency-Key, in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  const emails: string[] = [];
  let counter = 0;
  let ipCounter = 0;
  // The addresses 100.64.83.x are for this file only.
  const ip = () => `100.64.83.${(ipCounter++ % 250) + 1}`;

  const signUp = async (label: string) => {
    const email = `${label}-${run}-${++counter}@example.org`;
    emails.push(email);
    const response = await call("/auth/sign-up/email", {
      method: "POST",
      body: { name: `Example ${label}`, email, password: PASSWORD },
      headers: { origin: BASE, "cf-connecting-ip": ip() },
    });
    expect(response.status, response.text).toBe(200);
    const [person] = await db.select().from(user).where(eq(user.email, email));
    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.userId, person?.id ?? ""));
    return {
      cookie: cookieOf(response.headers),
      userId: person?.id ?? "",
      accountId: member?.accountId ?? "",
    };
  };

  // The person deletes a contact. The delete is held for a person to decide, so a request waits.
  const holdRequest = async (person: Awaited<ReturnType<typeof signUp>>) => {
    const headers = { cookie: person.cookie, origin: APP };
    const saved = await call("/v1/contacts", {
      method: "POST",
      body: { email: `held-${run}-${++counter}@example.org` },
      headers,
    });
    expect(saved.status, saved.text).toBeLessThan(300);
    const id = String(json(saved.text).id);
    const removed = await call(`/v1/contacts/${id}`, { method: "DELETE", headers });
    expect(removed.status, removed.text).toBe(202);
    const [request] = await db
      .select()
      .from(approvalRequests)
      .where(
        and(eq(approvalRequests.accountId, person.accountId), eq(approvalRequests.subjectId, id)),
      );
    if (!request) throw new Error("Setup failed.");
    return { contactId: id, approvalId: request.id };
  };

  const statusOf = async (id: string) =>
    (await db.select().from(approvalRequests).where(eq(approvalRequests.id, id)))[0]?.status;

  beforeAll(async () => {
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.83.%'`);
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
        await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
        await db
          .delete(activityLogEntries)
          .where(inArray(activityLogEntries.accountId, accountIds));
        await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
        await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
        await db.delete(accounts).where(inArray(accounts.id, accountIds));
      }
      await db.delete(session).where(inArray(session.userId, userIds));
      await db.delete(account).where(inArray(account.userId, userIds));
      await db.delete(user).where(inArray(user.id, userIds));
    }
    await db.delete(rateLimit).where(sql`${rateLimit.key} like '100.64.83.%'`);
    await close();
  });

  it("lets a person take back their own request with the cookie, twice, and keeps the contact", async () => {
    const person = await signUp("owner");
    const { contactId, approvalId } = await holdRequest(person);
    const headers = { cookie: person.cookie, origin: APP };
    const first = await call(`/v1/approvals/${approvalId}/withdraw`, { method: "POST", headers });
    expect(first.status, first.text).toBe(200);
    expect(json(first.text)).toEqual({ id: approvalId, status: "withdrawn", changed: true });
    const second = await call(`/v1/approvals/${approvalId}/withdraw`, { method: "POST", headers });
    expect(second.status).toBe(200);
    expect(json(second.text)).toEqual({ id: approvalId, status: "withdrawn", changed: false });
    expect(await statusOf(approvalId)).toBe("withdrawn");
    expect(await db.select().from(contacts).where(eq(contacts.id, contactId))).toHaveLength(1);
    const [entry] = await db
      .select()
      .from(activityLogEntries)
      .where(
        and(
          eq(activityLogEntries.targetId, approvalId),
          eq(activityLogEntries.action, "approval.withdrawn.delete_data"),
        ),
      );
    expect(entry).toMatchObject({ actorType: "person", actorId: person.userId });
  });

  it("does not let a person take back the request of another person, and answers 404 as for an unknown ID", async () => {
    const asker = await signUp("asker");
    const stranger = await signUp("stranger");
    const { approvalId } = await holdRequest(asker);
    const headers = { cookie: stranger.cookie, origin: APP };
    const other = await call(`/v1/approvals/${approvalId}/withdraw`, { method: "POST", headers });
    const unknown = await call(`/v1/approvals/apr_${"z".repeat(24)}/withdraw`, {
      method: "POST",
      headers,
    });
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(json(other.text)).toMatchObject({ error: { code: "approval_not_found" } });
    expect((json(other.text).error as { message: string }).message).toBe(
      (json(unknown.text).error as { message: string }).message,
    );
    expect(await statusOf(approvalId)).toBe("pending");
  });

  it("does not let a person take back the request of a key", async () => {
    const person = await signUp("keyrequest");
    const [made] = await db
      .insert(approvalRequests)
      .values({
        accountId: person.accountId,
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${run}`,
        summary: "Remove the thing.",
        requestedByType: "key",
        requestedById: person.userId,
      })
      .returning({ id: approvalRequests.id });
    const id = made?.id ?? "";
    const response = await call(`/v1/approvals/${id}/withdraw`, {
      method: "POST",
      headers: { cookie: person.cookie, origin: APP },
    });
    expect(response.status).toBe(404);
    expect(await statusOf(id)).toBe("pending");
  });

  it("refuses the cookie without a trusted Origin header, and changes nothing", async () => {
    const person = await signUp("origin");
    const { approvalId } = await holdRequest(person);
    const response = await call(`/v1/approvals/${approvalId}/withdraw`, {
      method: "POST",
      headers: { cookie: person.cookie, origin: "https://evil.example.test" },
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await statusOf(approvalId)).toBe("pending");
  });

  it("still lets a key take back its own request", async () => {
    const person = await signUp("keyowner");
    const made = await createApiKey(db, {
      accountId: person.accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes: ["approvals:read"],
    });
    if (!made.ok) throw new Error("Setup failed.");
    const [request] = await db
      .insert(approvalRequests)
      .values({
        accountId: person.accountId,
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${run}_key`,
        summary: "Remove the thing.",
        requestedByType: "key",
        requestedById: made.key.id,
      })
      .returning({ id: approvalRequests.id });
    const id = request?.id ?? "";
    const response = await call(`/v1/approvals/${id}/withdraw`, {
      method: "POST",
      headers: { authorization: `Bearer ${made.key.secret}` },
    });
    expect(response.status, response.text).toBe(200);
    expect(await statusOf(id)).toBe("withdrawn");
  });

  it("makes a key once for one Idempotency-Key, and a repeat gets 409 with the first ID and no secret", async () => {
    const person = await signUp("maker");
    const maker = await createApiKey(db, {
      accountId: person.accountId,
      actor: { type: "system" },
      name: "Example maker",
      scopes: ["keys:write", "keys:read", "emails:read"],
    });
    if (!maker.ok) throw new Error("Setup failed.");
    const headers = {
      authorization: `Bearer ${maker.key.secret}`,
      "idempotency-key": `make-${run}`,
    };
    const body = { name: "Made once", scopes: ["emails:read"] };
    const first = await call("/v1/keys", { method: "POST", body, headers });
    expect(first.status, first.text).toBe(201);
    const made = json(first.text) as { id: string; secret: string };
    expect(made.secret).toMatch(/^sk_/);
    const again = await call("/v1/keys", { method: "POST", body, headers });
    expect(again.status).toBe(409);
    const error = json(again.text).error as { code: string; message: string; field: string };
    expect(error.code).toBe("key_already_created");
    expect(error.field).toBe("Idempotency-Key");
    expect(error.message).toContain(made.id);
    expect(again.text).not.toContain(made.secret);
    expect(again.text).not.toContain("sk_");
    const rows = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.accountId, person.accountId), eq(apiKeys.name, "Made once")));
    expect(rows).toHaveLength(1);
    // A call without the header still makes a key, as before.
    const plain = await call("/v1/keys", {
      method: "POST",
      body: { name: "Plain", scopes: ["emails:read"] },
      headers: { authorization: `Bearer ${maker.key.secret}` },
    });
    expect(plain.status, plain.text).toBe(201);
  });

  it("refuses a bad Idempotency-Key with 400 and makes no key", async () => {
    const person = await signUp("badheader");
    const maker = await createApiKey(db, {
      accountId: person.accountId,
      actor: { type: "system" },
      name: "Example maker",
      scopes: ["keys:write"],
    });
    if (!maker.ok) throw new Error("Setup failed.");
    const response = await call("/v1/keys", {
      method: "POST",
      body: { name: "Never", scopes: ["keys:write"] },
      headers: { authorization: `Bearer ${maker.key.secret}`, "idempotency-key": "has space" },
    });
    expect(response.status).toBe(400);
    expect(json(response.text)).toMatchObject({
      error: { code: "invalid_request", field: "Idempotency-Key" },
    });
    expect(
      await db
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.accountId, person.accountId), eq(apiKeys.name, "Never"))),
    ).toHaveLength(0);
  });
});
