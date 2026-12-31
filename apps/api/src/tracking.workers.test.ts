import { env } from "cloudflare:workers";
import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { buildClickLink, buildOpenLink } from "@altsend/email";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";

// These tests run the open and click routes (D-136) in the real Cloudflare runtime: the Worker,
// Hono, core and a real Postgres through a Hyperdrive binding. The links are made by the real link
// builder. Needs a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

// Made-up values.
const SECRET = "example-secret-0123456789-abcdefghijkl";
const BASE_URL = "https://links.example.com";
const TARGET = "https://shop.example.org/offer?a=1&b=2";

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    HYPERDRIVE: hyperdrive,
    UNSUBSCRIBE_SECRET: SECRET,
    ...overrides,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function call(request: Request, environment: ReturnType<typeof makeEnv>): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(request, environment, ctx);
  await response.clone().arrayBuffer();
  await Promise.all(pending);
  return response;
}

const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);
const config = { baseUrl: BASE_URL, secret: SECRET };

describe("the open and click routes in the Worker", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("with a bad setup", () => {
    it("answers a click with 500 and plain text when the secret is missing, and logs only the name", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request(`${BASE_URL}/t/c/msg_example.x.y`),
        makeEnv({ UNSUBSCRIBE_SECRET: undefined }),
      );
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("text/plain");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain("UNSUBSCRIBE_SECRET");
      expect(String(log.mock.calls[0]?.[0])).toContain("UNSUBSCRIBE_SECRET");
    });

    it("answers an open with 500 and plain text when the secret is missing", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request(`${BASE_URL}/t/o/msg_example.x`),
        makeEnv({ UNSUBSCRIBE_SECRET: undefined }),
      );
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("text/plain");
    });

    it("answers 500 for a bad TRACKING_MACHINE_MIN_SECONDS, and never shows the value", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request(`${BASE_URL}/t/c/msg_example.x.y`),
        makeEnv({ TRACKING_MACHINE_MIN_SECONDS: "soon" }),
      );
      expect(response.status).toBe(500);
      expect(String(log.mock.calls[0]?.[0])).toContain("TRACKING_MACHINE_MIN_SECONDS");
      expect(String(log.mock.calls[0]?.[0])).not.toContain("soon");
    });

    it("answers 500 when the HYPERDRIVE binding is missing", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request(`${BASE_URL}/t/c/msg_example.x.y`),
        makeEnv({ HYPERDRIVE: undefined }),
      );
      expect(response.status).toBe(500);
      expect(String(log.mock.calls[0]?.[0])).toContain("HYPERDRIVE");
    });

    it("does not stop the API: a bad tracking setting leaves /v1 with its own answer", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request("https://api.example.test/v1/emails", { method: "POST" }),
        makeEnv({ TRACKING_MACHINE_MIN_SECONDS: "soon" }),
      );
      // MAX_REQUEST_BYTES is not set in this test, so the API answers its own JSON error.
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.text()).toContain("server_misconfigured");
    });
  });

  describe("which paths belong to the routes", () => {
    it("leaves a path that only starts with the same letter to the API", async () => {
      const response = await call(
        new Request("https://api.example.test/templates"),
        makeEnv({ MAX_REQUEST_BYTES: "100000" }),
      );
      expect(response.headers.get("content-type")).toContain("application/json");
    });

    it("answers /t/ paths we do not know in plain text, not in the API's JSON", async () => {
      const response = await call(new Request(`${BASE_URL}/t/x/abc`), makeEnv());
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("text/plain");
    });
  });

  describe("with a real database", () => {
    if (hyperdrive === undefined) {
      throw new Error(
        "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
      );
    }
    const { db, close } = createDb(hyperdrive.connectionString);
    const accountIds: string[] = [];
    let a = "";
    let domainA = "";
    let counter = 0;

    async function makeEmail(stream: "marketing" | "transactional" = "marketing") {
      const [contact] = await db
        .insert(contacts)
        .values({
          accountId: a,
          email: `tracking${++counter}@example.org`,
          subscriptionStatus: "subscribed",
        })
        .returning();
      if (!contact) throw new Error("Setup failed.");
      const [message] = await db
        .insert(messages)
        .values({
          accountId: a,
          domainId: domainA,
          contactId: contact.id,
          stream,
          fromAddress: "news@verified.example.com",
          subject: "Our news",
          status: "delivered",
          sentAt: new Date("2026-12-01T00:00:00Z"),
        })
        .returning({ id: messages.id });
      if (!message) throw new Error("Setup failed.");
      return message.id;
    }
    const eventsOf = (messageId: string) =>
      db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId));

    beforeAll(async () => {
      const [row] = await db.insert(accounts).values({ name: "Example Tracking Page" }).returning();
      if (!row) throw new Error("Setup failed.");
      accountIds.push(row.id);
      a = row.id;
      const [domain] = await db
        .insert(domains)
        .values({ accountId: a, name: "verified.example.com", status: "verified" })
        .returning();
      domainA = domain?.id ?? "";
    });

    afterAll(async () => {
      for (const id of accountIds) {
        await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
        await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
        await db.delete(suppressions).where(eq(suppressions.accountId, id));
        await db.delete(messages).where(eq(messages.accountId, id));
        await db.delete(contacts).where(eq(contacts.accountId, id));
        await db.delete(domains).where(eq(domains.accountId, id));
        await db.delete(accounts).where(eq(accounts.id, id));
      }
      await close();
    });

    it("saves an open from a real link and answers the picture", async () => {
      const messageId = await makeEmail();
      const token = tokenOf(await buildOpenLink(config, messageId));
      const response = await call(
        new Request(`${BASE_URL}/t/o/${token}`, {
          headers: { "user-agent": "Example Browser/1.0" },
        }),
        makeEnv(),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/gif");
      const events = await eventsOf(messageId);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ accountId: a, type: "opened" });
      // The email was sent long ago, and the browser is not a program.
      expect(events[0]?.likelyMachine).toBe(false);
    });

    it("marks an open from a program", async () => {
      const messageId = await makeEmail();
      const token = tokenOf(await buildOpenLink(config, messageId));
      await call(
        new Request(`${BASE_URL}/t/o/${token}`, { headers: { "user-agent": "curl/8.0" } }),
        makeEnv(),
      );
      const events = await eventsOf(messageId);
      expect(events).toHaveLength(1);
      expect(events[0]?.likelyMachine).toBe(true);
    });

    it("saves a click, goes to the signed address and changes nothing else", async () => {
      const messageId = await makeEmail();
      const token = tokenOf((await buildClickLink(config, messageId, TARGET)) ?? "");
      const response = await call(
        new Request(`${BASE_URL}/t/c/${token}`, {
          headers: { "user-agent": "Example Browser/1.0" },
        }),
        makeEnv(),
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(TARGET);
      expect((await eventsOf(messageId)).map((e) => e.type)).toEqual(["clicked"]);
      const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
      expect(row?.status).toBe("delivered");
      expect(await db.select().from(suppressions).where(eq(suppressions.accountId, a))).toEqual([]);
    });

    it("saves nothing for a bad token, a transactional email, or a message that is not there", async () => {
      const transactional = await makeEmail("transactional");
      const missing = "msg_doesnotexistdoesnotexi";
      for (const id of [transactional, missing]) {
        const response = await call(
          new Request(`${BASE_URL}/t/o/${tokenOf(await buildOpenLink(config, id))}`),
          makeEnv(),
        );
        // The picture is still the answer: nobody can tell which emails exist.
        expect(response.status).toBe(200);
      }
      const bad = await call(new Request(`${BASE_URL}/t/o/${transactional}.AAAA`), makeEnv());
      expect(bad.status).toBe(200);
      expect(await eventsOf(transactional)).toEqual([]);
    });

    it("still sends the person on when the open cannot be saved, because the message is gone", async () => {
      const missing = "msg_doesnotexistdoesnotexi";
      const token = tokenOf((await buildClickLink(config, missing, TARGET)) ?? "");
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(new Request(`${BASE_URL}/t/c/${token}`), makeEnv());
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(TARGET);
    });

    it("reads an old secret, so a link made before a change of secret still works", async () => {
      const messageId = await makeEmail();
      const old = "old-example-secret-9876543210-zyxwvutsr";
      const token = tokenOf(
        (await buildClickLink({ ...config, secret: old }, messageId, TARGET)) ?? "",
      );
      const response = await call(
        new Request(`${BASE_URL}/t/c/${token}`),
        makeEnv({ UNSUBSCRIBE_PREVIOUS_SECRETS: JSON.stringify([old]) }),
      );
      expect(response.status).toBe(302);
      expect((await eventsOf(messageId)).map((e) => e.type)).toEqual(["clicked"]);
    });

    it("uses TRACKING_MACHINE_MIN_SECONDS from the settings", async () => {
      // Both emails were sent one minute ago. With the default (10 seconds) that is late enough for
      // a person. With 3600 seconds it is too soon, so the open is marked.
      const open = async (settings: Record<string, unknown>) => {
        const messageId = await makeEmail();
        await db
          .update(messages)
          .set({ sentAt: new Date(Date.now() - 60_000) })
          .where(eq(messages.id, messageId));
        const token = tokenOf(await buildOpenLink(config, messageId));
        await call(
          new Request(`${BASE_URL}/t/o/${token}`, {
            headers: { "user-agent": "Example Browser/1.0" },
          }),
          makeEnv(settings),
        );
        return (await eventsOf(messageId))[0]?.likelyMachine;
      };
      expect(await open({})).toBe(false);
      expect(await open({ TRACKING_MACHINE_MIN_SECONDS: "3600" })).toBe(true);
      expect(await open({ TRACKING_MACHINE_MIN_SECONDS: "0" })).toBe(false);
    });
  });
});
