import { env } from "cloudflare:workers";
import { createApiKey, createR2BodyStore } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";

// These tests run the whole door in the real Cloudflare runtime: the Worker, Hono, Zod, core, a
// real Postgres through a Hyperdrive binding, and R2. Only the queue is a recording fake. Needs a
// migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

type Sent = { job: { accountId: string; messageId: string } };

function makeEnv(sent: Sent[], overrides: Record<string, unknown> = {}) {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    TRANSACTIONAL_QUEUE: {
      send: async (job: Sent["job"]) => {
        sent.push({ job });
      },
    },
    MAX_REQUEST_BYTES: "100000",
    ...overrides,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

// A fake execution context that remembers what the Worker asked to finish later.
function makeContext() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  return { ctx, pending, settle: () => Promise.all(pending) };
}

async function call(
  request: Request,
  environment: ReturnType<typeof makeEnv>,
): Promise<{ response: Response; waited: number }> {
  const { ctx, pending, settle } = makeContext();
  const response = await worker.fetch(request, environment, ctx);
  await settle();
  return { response, waited: pending.length };
}

const postEmail = (
  secret: string | undefined,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  new Request("https://api.example.test/v1/emails", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret === undefined ? {} : { authorization: `Bearer ${secret}` }),
      ...headers,
    },
    body: JSON.stringify(body),
  });

describe("the API Worker", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("with a bad setup", () => {
    const secret = `sk_${"A".repeat(43)}`;

    it("answers 500 'not set up' when MAX_REQUEST_BYTES is missing, and says nothing about why", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { response } = await call(
        postEmail(secret, {}),
        makeEnv([], { MAX_REQUEST_BYTES: undefined }),
      );
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(text).toContain("server_misconfigured");
      expect(text).not.toContain("MAX_REQUEST_BYTES");
      expect(String(log.mock.calls[0]?.[0])).toContain("MAX_REQUEST_BYTES");
    });

    it("answers 500 'not set up' for a bad setting, and never repeats its value", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { response } = await call(
        postEmail(secret, {}),
        makeEnv([], { MAX_REQUEST_BYTES: "abc-not-a-number" }),
      );
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("abc-not-a-number");
      expect(String(log.mock.calls[0]?.[0])).not.toContain("abc-not-a-number");
    });

    it("answers 500 'not set up' when the HYPERDRIVE binding is missing", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { response } = await call(
        postEmail(secret, {}),
        makeEnv([], { HYPERDRIVE: undefined }),
      );
      expect(response.status).toBe(500);
      expect(await response.text()).toContain("server_misconfigured");
      expect(String(log.mock.calls[0]?.[0])).toContain("HYPERDRIVE");
    });
  });

  describe("with a real database", () => {
    const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
      .HYPERDRIVE?.connectionString;
    if (connectionString === undefined) {
      throw new Error(
        "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
      );
    }
    const { db, close } = createDb(connectionString);
    const bodies = createR2BodyStore(env.BODIES);
    const accountIds: string[] = [];
    const realFetch = globalThis.fetch;
    const outsideCalls: string[] = [];
    let a = "";
    let b = "";
    let keyA = { id: "", secret: "" };
    let keyB = { id: "", secret: "" };
    let counter = 0;

    const email = (overrides: Record<string, unknown> = {}) => ({
      from: "hello@verified.example.com",
      to: `person${++counter}@example.org`,
      subject: "Example subject",
      text: "Hello from the door test.",
      ...overrides,
    });
    const rowOf = async (id: string) => {
      const [row] = await db.select().from(messages).where(eq(messages.id, id));
      return row;
    };
    const countFor = async (accountId: string) =>
      (await db.select().from(messages).where(eq(messages.accountId, accountId))).length;
    const makeKey = async (accountId: string) => {
      const result = await createApiKey(db, {
        accountId,
        actor: { type: "system" },
        name: "Example door key",
        scopes: ["emails:send"],
      });
      if (!result.ok) throw new Error("Setup failed.");
      return { id: result.key.id, secret: result.key.secret };
    };

    beforeAll(async () => {
      const rows = await db
        .insert(accounts)
        .values([{ name: "Example Door A" }, { name: "Example Door B" }])
        .returning();
      for (const row of rows) accountIds.push(row.id);
      a = accountIds[0] ?? "";
      b = accountIds[1] ?? "";
      await db.insert(domains).values([
        { accountId: a, name: "verified.example.com", status: "verified" },
        { accountId: b, name: "other.example.com", status: "verified" },
      ]);
      keyA = await makeKey(a);
      keyB = await makeKey(b);
      // The door must never call anything outside: SES is for the queue Worker.
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        outsideCalls.push(String(input instanceof Request ? input.url : input));
        throw new Error("The door must not call the network.");
      }) as typeof fetch;
    });

    afterAll(async () => {
      globalThis.fetch = realFetch;
      for (const id of accountIds) {
        await db.delete(suppressions).where(eq(suppressions.accountId, id));
        await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
        await db.delete(messages).where(eq(messages.accountId, id));
        await db.delete(contacts).where(eq(contacts.accountId, id));
        await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
        await db.delete(domains).where(eq(domains.accountId, id));
        await db.delete(accounts).where(eq(accounts.id, id));
      }
      await close();
    });

    it("saves the email, saves the body in R2, queues two IDs, and answers 202", async () => {
      const sent: Sent[] = [];
      const body = email({ html: "<p>Hello.</p>" });
      const { response, waited } = await call(postEmail(keyA.secret, body), makeEnv(sent));

      expect(response.status).toBe(202);
      const answer = (await response.json()) as { id: string; status: string; duplicate: boolean };
      expect(answer).toMatchObject({ status: "queued", duplicate: false });
      expect(answer.id).toMatch(/^msg_[0-9A-Za-z]{24}$/);

      const row = await rowOf(answer.id);
      expect(row).toMatchObject({
        accountId: a,
        stream: "transactional",
        status: "queued",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
      });
      expect(await bodies.get({ accountId: a, messageId: answer.id })).toEqual({
        text: "Hello from the door test.",
        html: "<p>Hello.</p>",
      });
      expect(sent).toEqual([{ job: { accountId: a, messageId: answer.id } }]);
      // The key is the actor in the log.
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.targetId, answer.id));
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        accountId: a,
        actorType: "key",
        actorId: keyA.id,
        action: "message.queued",
      });
      // The database connection is closed after the answer.
      expect(waited).toBe(1);
    });

    it("never calls SES or anything else outside, and never puts the key or the address in the log", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const body = email();
      await call(postEmail(keyA.secret, body), makeEnv([]));
      expect(outsideCalls).toEqual([]);
      const logged = JSON.stringify([...log.mock.calls, ...error.mock.calls]);
      expect(logged).not.toContain(keyA.secret);
      expect(logged).not.toContain(body.to);
    });

    it("answers 401 with no key, a wrong key and a malformed key, and saves nothing", async () => {
      const before = await countFor(a);
      const sent: Sent[] = [];
      for (const secret of [undefined, `sk_${"Z".repeat(43)}`, "not-a-key"]) {
        const { response } = await call(postEmail(secret, email()), makeEnv(sent));
        expect(response.status).toBe(401);
        expect((await response.json()) as unknown).toMatchObject({
          error: { code: "invalid_key" },
        });
      }
      expect(await countFor(a)).toBe(before);
      expect(sent).toEqual([]);
    });

    it("answers 401 for a revoked key, and saves nothing", async () => {
      const revoked = await makeKey(a);
      await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, revoked.id));
      const before = await countFor(a);
      const { response } = await call(postEmail(revoked.secret, email()), makeEnv([]));
      expect(response.status).toBe(401);
      expect(await countFor(a)).toBe(before);
    });

    it("treats the same Idempotency-Key as the same email, and queues it again", async () => {
      const sent: Sent[] = [];
      const body = email();
      const headers = { "idempotency-key": "order-door-1" };
      const first = await call(postEmail(keyA.secret, body, headers), makeEnv(sent));
      const second = await call(postEmail(keyA.secret, body, headers), makeEnv(sent));
      const one = (await first.response.json()) as { id: string; duplicate: boolean };
      const two = (await second.response.json()) as { id: string; duplicate: boolean };
      expect(first.response.status).toBe(202);
      expect(second.response.status).toBe(202);
      expect(one.duplicate).toBe(false);
      expect(two).toMatchObject({ id: one.id, duplicate: true });
      expect(sent.map((entry) => entry.job.messageId)).toEqual([one.id, one.id]);
      const rows = await db
        .select()
        .from(messages)
        .where(eq(messages.idempotencyKey, "order-door-1"));
      expect(rows.filter((row) => row.accountId === a)).toHaveLength(1);
    });

    it("keeps one account's Idempotency-Key apart from another's", async () => {
      const headers = { "idempotency-key": "order-door-shared" };
      const fromA = await call(postEmail(keyA.secret, email(), headers), makeEnv([]));
      const fromB = await call(
        postEmail(keyB.secret, email({ from: "hello@other.example.com" }), headers),
        makeEnv([]),
      );
      const idA = ((await fromA.response.json()) as { id: string }).id;
      const idB = ((await fromB.response.json()) as { id: string }).id;
      expect(idA).not.toBe(idB);
      expect((await rowOf(idA))?.accountId).toBe(a);
      expect((await rowOf(idB))?.accountId).toBe(b);
    });

    it("answers 404 when a key sends from another account's domain, and saves nothing", async () => {
      const before = await countFor(a);
      const sent: Sent[] = [];
      const { response } = await call(
        postEmail(keyA.secret, email({ from: "hello@other.example.com" })),
        makeEnv(sent),
      );
      expect(response.status).toBe(404);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "sender_domain_not_found" },
      });
      expect(await countFor(a)).toBe(before);
      expect(sent).toEqual([]);
    });

    it("cannot be pointed at another account with an account ID in the body", async () => {
      const beforeB = await countFor(b);
      const { response } = await call(
        postEmail(keyA.secret, { ...email(), accountId: b }),
        makeEnv([]),
      );
      expect(response.status).toBe(400);
      expect((await response.json()) as unknown).toMatchObject({ error: { field: "accountId" } });
      expect(await countFor(b)).toBe(beforeB);
    });

    it("answers 422 for a suppressed address, and queues nothing", async () => {
      const to = `suppressed${++counter}@example.org`;
      await db
        .insert(suppressions)
        .values({ accountId: a, email: to, reason: "bounce", scope: "all" });
      const sent: Sent[] = [];
      const { response } = await call(postEmail(keyA.secret, email({ to })), makeEnv(sent));
      expect(response.status).toBe(422);
      expect((await response.json()) as unknown).toMatchObject({
        error: { code: "recipient_suppressed" },
      });
      expect(sent).toEqual([]);
    });

    it("answers 403 for a free-mailbox sender, and 400 for a bad address", async () => {
      const free = await call(postEmail(keyA.secret, email({ from: "me@gmail.com" })), makeEnv([]));
      expect(free.response.status).toBe(403);
      const bad = await call(postEmail(keyA.secret, email({ to: "not-an-address" })), makeEnv([]));
      expect(bad.response.status).toBe(400);
      expect((await bad.response.json()) as unknown).toMatchObject({
        error: { code: "invalid_email", field: "to" },
      });
    });

    it("answers 400 when there is no body text at all", async () => {
      const { response } = await call(
        postEmail(keyA.secret, { ...email(), text: undefined, html: undefined }),
        makeEnv([]),
      );
      expect(response.status).toBe(400);
      expect((await response.json()) as unknown).toMatchObject({ error: { code: "invalid_body" } });
    });

    it("answers 413 for a body over the limit, and saves nothing", async () => {
      const before = await countFor(a);
      const { response } = await call(
        postEmail(keyA.secret, email({ text: "x".repeat(500) })),
        makeEnv([], { MAX_REQUEST_BYTES: "200" }),
      );
      expect(response.status).toBe(413);
      expect(await countFor(a)).toBe(before);
    });

    it("answers 503 when the queue is down, with the email saved, and a retry with the same key queues it", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const down = makeEnv([], {
        TRANSACTIONAL_QUEUE: {
          send: async () => {
            throw new Error("The queue is down.");
          },
        },
      });
      const headers = { "idempotency-key": "order-door-queue-down" };
      const body = email();
      const failed = await call(postEmail(keyA.secret, body, headers), down);
      expect(failed.response.status).toBe(503);
      expect((await failed.response.json()) as unknown).toMatchObject({
        error: { code: "queue_unavailable" },
      });
      const [saved] = await db
        .select()
        .from(messages)
        .where(eq(messages.idempotencyKey, "order-door-queue-down"));
      expect(saved).toMatchObject({ accountId: a, status: "queued" });

      const sent: Sent[] = [];
      const retry = await call(postEmail(keyA.secret, body, headers), makeEnv(sent));
      expect(retry.response.status).toBe(202);
      expect((await retry.response.json()) as unknown).toMatchObject({
        id: saved?.id,
        duplicate: true,
      });
      expect(sent).toEqual([{ job: { accountId: a, messageId: saved?.id ?? "" } }]);
    });

    it("answers 404 for an unknown route, and 405 for the wrong method", async () => {
      const unknown = await call(
        new Request("https://api.example.test/v1/nothing", { method: "POST" }),
        makeEnv([]),
      );
      expect(unknown.response.status).toBe(404);
      const wrong = await call(
        new Request("https://api.example.test/v1/emails", { method: "PUT" }),
        makeEnv([]),
      );
      expect(wrong.response.status).toBe(405);
      expect(wrong.response.headers.get("allow")).toBe("GET, POST");
    });
  });
});
