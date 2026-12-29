import { env } from "cloudflare:workers";
import { createApiKey, revokeApiKey } from "@altsend/core";
import { accounts, activityLogEntries, apiKeys, createDb, domains, eq } from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// GET /v1/domains and GET /v1/domains/{id} in the real Cloudflare runtime: the Worker, Hono, core
// and a real Postgres through a Hyperdrive binding (D-061). Needs a migrated Postgres: set
// DATABASE_URL (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The domain reads must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function request(path: string, secret?: string, method = "GET") {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method,
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, headers: response.headers, text };
}

const get = (path: string, secret?: string) => request(path, secret);

describe("domain reads in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);
  let a = "";
  let b = "";
  let readerA = { id: "", secret: "" };
  let emailOnlyA = { id: "", secret: "" };
  let readerB = { id: "", secret: "" };
  let verified = { id: "", name: "" };
  let pending = { id: "", name: "" };
  let failed = { id: "", name: "" };
  let theirs = { id: "", name: "" };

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

  const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

  async function addDomain(
    accountId: string,
    name: string,
    status: "pending" | "verified" | "failed",
    at: string,
  ) {
    const [row] = await db
      .insert(domains)
      .values({ accountId, name, status, createdAt: new Date(at) })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return { id: row.id, name };
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Domains Door A" }, { name: "Example Domains Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    verified = await addDomain(
      a,
      `verified-${tag}.example.com`,
      "verified",
      "2026-12-20T09:00:00Z",
    );
    pending = await addDomain(a, `pending-${tag}.example.com`, "pending", "2026-12-21T09:00:00Z");
    failed = await addDomain(a, `failed-${tag}.example.com`, "failed", "2026-12-22T09:00:00Z");
    theirs = await addDomain(b, `theirs-${tag}.example.com`, "verified", "2026-12-23T09:00:00Z");
    readerA = await makeKey(a, ["domains:read"]);
    emailOnlyA = await makeKey(a, ["emails:read", "contacts:read"]);
    readerB = await makeKey(b, ["domains:read"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("a key can be made with the domains:read scope", () => {
    expect(readerA.secret.startsWith("sk_")).toBe(true);
  });

  describe("GET /v1/domains", () => {
    it("walks the domains page by page with the cursor from the page before, newest first", async () => {
      const first = await get("/v1/domains?limit=2", readerA.secret);
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("no-store");
      const firstBody = json(first.text) as { data: { id: string }[]; nextCursor: string };
      expect(firstBody.data.map((row) => row.id)).toEqual([failed.id, pending.id]);
      expect(firstBody.data[1]).toEqual({
        id: pending.id,
        name: pending.name,
        status: "pending",
        createdAt: "2026-12-21T09:00:00.000Z",
      });

      const second = await get(
        `/v1/domains?limit=2&cursor=${encodeURIComponent(firstBody.nextCursor)}`,
        readerA.secret,
      );
      const secondBody = json(second.text) as { data: { id: string }[]; nextCursor: null };
      expect(secondBody.data.map((row) => row.id)).toEqual([verified.id]);
      expect(secondBody.nextCursor).toBeNull();
    });

    it("filters by status", async () => {
      const body = json((await get("/v1/domains?status=verified", readerA.secret)).text) as {
        data: { id: string; status: string }[];
      };
      expect(body.data).toEqual([expect.objectContaining({ id: verified.id, status: "verified" })]);
    });

    it("never gives a domain of another account", async () => {
      const mine = await get("/v1/domains?limit=100", readerA.secret);
      expect(mine.text).not.toContain(theirs.id);
      expect(mine.text).not.toContain(theirs.name);
      const asB = json((await get("/v1/domains", readerB.secret)).text) as {
        data: { id: string }[];
      };
      expect(asB.data.map((row) => row.id)).toEqual([theirs.id]);
    });

    it("answers 403 missing_scope to a key that may not read domains", async () => {
      const answer = await get("/v1/domains", emailOnlyA.secret);
      expect(answer.status).toBe(403);
      expect(answer.text).toContain("missing_scope");
    });

    it("answers 401 with no key, with a key we do not know and with a revoked key", async () => {
      expect((await get("/v1/domains")).status).toBe(401);
      expect((await get("/v1/domains", `sk_${"Z".repeat(43)}`)).status).toBe(401);
      const doomed = await makeKey(a, ["domains:read"]);
      expect((await get("/v1/domains", doomed.secret)).status).toBe(200);
      await revokeApiKey(db, { accountId: a, actor: { type: "system" }, keyId: doomed.id });
      expect((await get("/v1/domains", doomed.secret)).status).toBe(401);
    });

    it.each([
      ["?limit=0", 400, "invalid_limit"],
      ["?limit=101", 400, "invalid_limit"],
      ["?limit=abc", 400, "invalid_request"],
      ["?cursor=notacursor", 400, "invalid_cursor"],
      ["?status=deleted", 400, "invalid_request"],
      ["?page=2", 400, "invalid_request"],
    ])("answers %s with %s %s", async (query, status, code) => {
      const answer = await get(`/v1/domains${query}`, readerA.secret);
      expect(answer.status).toBe(status);
      expect(answer.text).toContain(code);
    });

    it("answers 405 for another method, saying GET and POST are allowed", async () => {
      const answer = await request("/v1/domains", readerA.secret, "PUT");
      expect(answer.status).toBe(405);
      expect(answer.headers.get("allow")).toBe("GET, POST");
    });
  });

  describe("GET /v1/domains/{id}", () => {
    it("gives one domain with its name, status and time", async () => {
      const answer = await get(`/v1/domains/${failed.id}`, readerA.secret);
      expect(answer.status).toBe(200);
      expect(answer.headers.get("cache-control")).toBe("no-store");
      expect(json(answer.text)).toEqual({
        id: failed.id,
        name: failed.name,
        status: "failed",
        createdAt: "2026-12-22T09:00:00.000Z",
      });
    });

    it("answers the same 404 for a domain of another account as for one that does not exist", async () => {
      const other = await get(`/v1/domains/${theirs.id}`, readerA.secret);
      const missing = await get("/v1/domains/dom_doesnotexist000000000000", readerA.secret);
      expect(other.status).toBe(404);
      expect(other.text).toBe(missing.text);
      expect(other.text).toContain("domain_not_found");
      expect(other.text).not.toContain(theirs.name);
    });

    it("answers 404 for an ID that cannot be one of ours", async () => {
      const answer = await get("/v1/domains/mail.example.com", readerA.secret);
      expect(answer.status).toBe(404);
      expect(answer.text).toContain("domain_not_found");
    });

    it("answers 403 missing_scope to a key that may not read domains", async () => {
      const answer = await get(`/v1/domains/${verified.id}`, emailOnlyA.secret);
      expect(answer.status).toBe(403);
      expect(answer.text).toContain("missing_scope");
    });

    it("answers 401 with no key", async () => {
      expect((await get(`/v1/domains/${verified.id}`)).status).toBe(401);
    });
  });
});
