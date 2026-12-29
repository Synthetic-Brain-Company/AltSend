import { env } from "cloudflare:workers";
import { createApiKey, decideApprovalAs, type PersonCaller } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  createDb,
  domains,
  inArray,
} from "@altsend/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The domain setup routes in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-099). SES is a stand-in: the test replaces `fetch`. No
// test calls SES. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

const SES_SETTINGS = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "test-access-key-id",
  SES_SECRET_ACCESS_KEY: "test-secret-access-key",
  SES_CONFIGURATION_SET: "example-events",
};

function makeEnv(withSes: boolean) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The domain routes must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
    ...(withSes ? SES_SETTINGS : {}),
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(
  path: string,
  secret: string,
  init: { method?: string; body?: unknown; ses?: boolean } = {},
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
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    makeEnv(init.ses ?? true),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const json = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

// What SES says, and what it was asked. The test changes `state` to move the domain along.
const sesCalls: string[] = [];
let sesState: "PENDING" | "SUCCESS" = "PENDING";
const realFetch = globalThis.fetch;

function installFakeSes() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    if (!url.hostname.startsWith("email.")) return realFetch(input, init);
    sesCalls.push(`${request.method} ${url.pathname}`);
    if (request.method === "DELETE") return new Response("{}", { status: 200 });
    return new Response(
      JSON.stringify({
        IdentityType: "DOMAIN",
        VerifiedForSendingStatus: sesState === "SUCCESS",
        DkimAttributes: { Status: sesState, Tokens: ["aaa111", "bbb222", "ccc333"] },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

describe("the domain setup routes in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let writerA = { id: "", secret: "" };
  let readerA = { id: "", secret: "" };
  let approverA = { id: "", secret: "" };
  let writerB = { id: "", secret: "" };
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  const nameOf = () => `w${++counter}-${run}.example.com`;

  const makeKey = async (accountId: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return { id: result.key.id, secret: result.key.secret };
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Domains Door A" }, { name: "Example Domains Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    writerA = await makeKey(a, ["domains:write", "domains:read"]);
    readerA = await makeKey(a, ["domains:read"]);
    approverA = await makeKey(a, ["approvals:read"]);
    writerB = await makeKey(b, ["domains:write", "domains:read"]);
    installFakeSes();
  });

  afterEach(() => {
    sesCalls.length = 0;
    sesState = "PENDING";
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  const person = (): PersonCaller => ({
    kind: "person",
    accountId: a,
    userId: "usr_exampleuser",
    role: "owner",
  });

  it("adds a domain, checks it, shows it, then removes it only after a person approved", async () => {
    const name = nameOf();

    // Add. The domain starts as pending, and the answer lists the three DNS records.
    const added = await request("/v1/domains", writerA.secret, { method: "POST", body: { name } });
    expect(added.status).toBe(201);
    expect(added.headers.get("cache-control")).toBe("no-store");
    const domain = json(added.text);
    expect(domain).toMatchObject({ name, status: "pending", created: true });
    expect(domain.dnsRecords).toEqual([
      { type: "CNAME", name: `aaa111._domainkey.${name}`, value: "aaa111.dkim.amazonses.com" },
      { type: "CNAME", name: `bbb222._domainkey.${name}`, value: "bbb222.dkim.amazonses.com" },
      { type: "CNAME", name: `ccc333._domainkey.${name}`, value: "ccc333.dkim.amazonses.com" },
    ]);
    const id = String(domain.id);
    expect(sesCalls).toEqual(["POST /v2/email/identities"]);

    // Adding it again gives the same domain and calls nothing.
    const again = await request("/v1/domains", writerA.secret, { method: "POST", body: { name } });
    expect(again.status).toBe(200);
    expect(json(again.text)).toMatchObject({ id, created: false });
    expect(sesCalls).toHaveLength(1);

    // The records can be read again later, with a read key.
    const records = await request(`/v1/domains/${id}/dns-records`, readerA.secret);
    expect(records.status).toBe(200);
    expect(json(records.text).dnsRecords).toEqual(domain.dnsRecords);

    // The first check: SES still waits for DNS.
    const waiting = await request(`/v1/domains/${id}/verify`, writerA.secret, { method: "POST" });
    expect(waiting.status).toBe(200);
    expect(json(waiting.text)).toMatchObject({ status: "pending", changed: false });

    // The second check: DNS is in place.
    sesState = "SUCCESS";
    const passed = await request(`/v1/domains/${id}/verify`, writerA.secret, { method: "POST" });
    expect(json(passed.text)).toMatchObject({ status: "verified", changed: true });
    const shown = await request(`/v1/domains/${id}`, readerA.secret);
    expect(json(shown.text)).toMatchObject({ id, name, status: "verified" });

    // Remove. The first call asks a person and removes nothing.
    sesCalls.length = 0;
    const asked = await request(`/v1/domains/${id}`, writerA.secret, { method: "DELETE" });
    expect(asked.status).toBe(202);
    const approval = json(asked.text).approval as { id: string; status: string };
    expect(approval.status).toBe("pending");
    expect(sesCalls).toEqual([]);
    expect(json((await request(`/v1/domains/${id}`, readerA.secret)).text)).toMatchObject({
      status: "verified",
    });

    // The request shows in the approval list, and a key cannot decide it.
    const listed = await request(
      "/v1/approvals?status=pending&kind=domain_change",
      approverA.secret,
    );
    expect((json(listed.text).data as { id: string }[]).map((item) => item.id)).toContain(
      approval.id,
    );
    const decide = await request(`/v1/approvals/${approval.id}`, approverA.secret, {
      method: "POST",
      body: { decision: "approve" },
    });
    expect(decide.status).toBe(404);
    expect(json((await request(`/v1/domains/${id}`, readerA.secret)).text)).toMatchObject({
      status: "verified",
    });

    // A person approves. The same call now removes the domain.
    const decided = await decideApprovalAs(db, person(), {
      approvalId: approval.id,
      decision: "approve",
    });
    expect(decided.ok).toBe(true);
    const removed = await request(`/v1/domains/${id}`, writerA.secret, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(json(removed.text)).toMatchObject({ id, status: "removed", changed: true });
    expect(sesCalls).toEqual([`DELETE /v2/email/identities/${name}`]);
    expect(json((await request(`/v1/domains/${id}`, readerA.secret)).text)).toMatchObject({
      status: "removed",
    });
    const gone = await request(`/v1/domains/${id}/dns-records`, readerA.secret);
    expect(json(gone.text).dnsRecords).toEqual([]);

    // Removing again is safe, and a removed domain cannot be checked.
    const twice = await request(`/v1/domains/${id}`, writerA.secret, { method: "DELETE" });
    expect(json(twice.text)).toMatchObject({ status: "removed", changed: false });
    const verifyGone = await request(`/v1/domains/${id}/verify`, writerA.secret, {
      method: "POST",
    });
    expect(verifyGone.status).toBe(404);
  });

  it("gives another account's domain the same 404 as a domain that does not exist", async () => {
    const added = await request("/v1/domains", writerA.secret, {
      method: "POST",
      body: { name: nameOf() },
    });
    const id = String(json(added.text).id);
    sesCalls.length = 0;
    for (const [path, method] of [
      [`/v1/domains/${id}/verify`, "POST"],
      [`/v1/domains/${id}/dns-records`, "GET"],
      [`/v1/domains/${id}`, "DELETE"],
    ] as const) {
      const answer = await request(path, writerB.secret, { method });
      expect(answer.status).toBe(404);
      expect(json(answer.text)).toMatchObject({ error: { code: "domain_not_found", field: "id" } });
    }
    expect(sesCalls).toEqual([]);
    expect(
      (
        await db
          .select()
          .from(approvalRequests)
          .where(inArray(approvalRequests.accountId, [b]))
      ).length,
    ).toBe(0);
  });

  it("refuses a domain that another account uses, with 409 domain_taken", async () => {
    const name = nameOf();
    await request("/v1/domains", writerA.secret, { method: "POST", body: { name } });
    const answer = await request("/v1/domains", writerB.secret, { method: "POST", body: { name } });
    expect(answer.status).toBe(409);
    expect(json(answer.text)).toMatchObject({ error: { code: "domain_taken", field: "name" } });
  });

  it("refuses a free mailbox domain and a name that is not a domain, with 400 invalid_domain", async () => {
    for (const name of ["gmail.com", "mail.gmail.com", "not a domain"]) {
      const answer = await request("/v1/domains", writerA.secret, {
        method: "POST",
        body: { name },
      });
      expect(answer.status).toBe(400);
      expect(json(answer.text)).toMatchObject({ error: { code: "invalid_domain", field: "name" } });
    }
    expect(sesCalls).toEqual([]);
  });

  it("answers 403 missing_scope for a key that may only read domains", async () => {
    const answer = await request("/v1/domains", readerA.secret, {
      method: "POST",
      body: { name: nameOf() },
    });
    expect(answer.status).toBe(403);
    expect(json(answer.text)).toMatchObject({ error: { code: "missing_scope" } });
    const del = await request("/v1/domains/dom_abcdefghijklmnopqrstuvwx", readerA.secret, {
      method: "DELETE",
    });
    expect(del.status).toBe(403);
    expect(sesCalls).toEqual([]);
  });

  it("answers 503 domain_service_unavailable and saves nothing when SES is not set up", async () => {
    const name = nameOf();
    const answer = await request("/v1/domains", writerA.secret, {
      method: "POST",
      body: { name },
      ses: false,
    });
    expect(answer.status).toBe(503);
    expect(json(answer.text)).toMatchObject({ error: { code: "domain_service_unavailable" } });
    expect(sesCalls).toEqual([]);
    const listed = await request("/v1/domains?limit=100", readerA.secret);
    expect((json(listed.text).data as { name: string }[]).map((d) => d.name)).not.toContain(name);
    // The rest of the API still works without the SES settings.
    expect((await request("/v1/domains", readerA.secret, { ses: false })).status).toBe(200);
  });

  it("answers 405 for a method that /v1/domains does not take", async () => {
    const answer = await request("/v1/domains", writerA.secret, { method: "PUT" });
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("GET, POST");
  });
});
