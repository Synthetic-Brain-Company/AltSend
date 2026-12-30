import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  createDb,
  domains,
  inArray,
  streamPauses,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The account routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-128). Needs a migrated Postgres: set DATABASE_URL (see
// `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv(extra: Record<string, string> = {}) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The account routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
    ...extra,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    settings?: Record<string, string>;
  } = {},
) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${secret}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    makeEnv(init.settings),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

describe("the account routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let readerA = { id: "", secret: "" };
  let limitedA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let noScopeA = { id: "", secret: "" };

  const makeKey = async (accountId: string, scopes: string[], dailyWriteLimit?: number) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
      ...(dailyWriteLimit === undefined ? {} : { dailyWriteLimit }),
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([
        { name: `Example Account Door A ${run}` },
        { name: `Example Account Door B ${run}` },
      ])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    const a = accountIds[0] ?? "";
    const b = accountIds[1] ?? "";
    readerA = await makeKey(a, ["account:read"]);
    limitedA = await makeKey(a, ["account:read", "contacts:write"], 10);
    noScopeA = await makeKey(a, ["emails:read", "usage:read"]);
    readerB = await makeKey(b, ["account:read"]);
    await db.insert(domains).values([
      { accountId: a, name: `acct-a1-${run}.example.com`, status: "verified" },
      { accountId: a, name: `acct-a2-${run}.example.com`, status: "pending" },
      { accountId: a, name: `acct-a3-${run}.example.com`, status: "removed" },
      { accountId: b, name: `acct-b1-${run}.example.com`, status: "verified" },
      { accountId: b, name: `acct-b2-${run}.example.com`, status: "verified" },
    ]);
    await db
      .insert(streamPauses)
      .values({ accountId: a, stream: "marketing", reason: "ses_block" });
  });

  afterAll(async () => {
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(streamPauses).where(inArray(streamPauses.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("gives the account of the key and no other", async () => {
    const a = await request("/v1/account", readerA.secret);
    expect(a.status).toBe(200);
    expect(a.headers.get("cache-control")).toBe("no-store");
    expect(json(a.text)).toMatchObject({
      id: accountIds[0],
      name: `Example Account Door A ${run}`,
    });
    const b = await request("/v1/account", readerB.secret);
    expect(json(b.text)).toMatchObject({ id: accountIds[1] });
  });

  it("counts the domains and shows the pause of the account of the key only", async () => {
    const a = await request("/v1/account/sending", readerA.secret);
    expect(a.status).toBe(200);
    const sent = json(a.text);
    expect(sent.domains).toEqual({ verified: 1, pending: 1, failed: 0 });
    expect(sent.streams).toMatchObject([
      { stream: "transactional", status: "running" },
      { stream: "marketing", status: "paused", pause: { reason: "ses_block" } },
    ]);
    const b = await request("/v1/account/sending", readerB.secret);
    expect(json(b.text).domains).toEqual({ verified: 2, pending: 0, failed: 0 });
    expect(json(b.text).streams).toMatchObject([{ status: "running" }, { status: "running" }]);
  });

  it("shows the limit of active contacts from the setting, and null without it", async () => {
    const none = await request("/v1/account/limits", readerA.secret);
    expect(json(none.text)).toMatchObject({ activeContacts: { limit: null } });
    const set = await request("/v1/account/limits", readerA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "250" },
    });
    expect(json(set.text)).toMatchObject({ activeContacts: { limit: 250 } });
  });

  it("shows the daily limit of the key, and null for a key with no limit", async () => {
    const before = await request("/v1/account/limits", limitedA.secret);
    expect(json(before.text).key).toMatchObject({
      dailyWriteLimit: 10,
      approvalMode: "pending_approval",
      expiresAt: null,
    });
    // A key with no limit shows null for both.
    const free = await request("/v1/account/limits", readerA.secret);
    expect(json(free.text).key).toMatchObject({ dailyWriteLimit: null, remainingToday: null });
  });

  it("answers server_misconfigured for a bad setting on the limits only, with no value", async () => {
    const bad = await request("/v1/account/limits", readerA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "many-12345" },
    });
    expect(bad.status).toBe(500);
    expect(json(bad.text)).toMatchObject({ error: { code: "server_misconfigured" } });
    expect(bad.text).toContain("ACTIVE_CONTACTS_LIMIT");
    expect(bad.text).not.toContain("many-12345");
    // The other two routes do not read the setting, so they still work.
    const account = await request("/v1/account", readerA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "many-12345" },
    });
    expect(account.status).toBe(200);
    const sending = await request("/v1/account/sending", readerA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "many-12345" },
    });
    expect(sending.status).toBe(200);
  });

  it("does not show a bad setting to a key that has no scope", async () => {
    const answer = await request("/v1/account/limits", noScopeA.secret, {
      settings: { ACTIVE_CONTACTS_LIMIT: "many-12345" },
    });
    expect(answer.status).toBe(403);
    expect(json(answer.text)).toMatchObject({ error: { code: "missing_scope" } });
  });

  it.each(["/v1/account", "/v1/account/limits", "/v1/account/sending"])(
    "answers 403 without account:read and 401 without a key on %s",
    async (path) => {
      expect((await request(path, noScopeA.secret)).status).toBe(403);
      expect((await request(path, "sk_wrong")).status).toBe(401);
    },
  );

  it("writes nothing to the activity log", async () => {
    const count = async () =>
      (
        await db
          .select({ id: activityLogEntries.id })
          .from(activityLogEntries)
          .where(inArray(activityLogEntries.accountId, accountIds))
      ).length;
    const before = await count();
    await request("/v1/account", readerA.secret);
    await request("/v1/account/limits", readerA.secret);
    await request("/v1/account/sending", readerA.secret);
    expect(await count()).toBe(before);
  });
});
