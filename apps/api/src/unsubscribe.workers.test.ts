import { env } from "cloudflare:workers";
import { createR2BodyStore, sendTransactional } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { buildUnsubscribeLink } from "@altsend/email";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";

// These tests run the unsubscribe page in the real Cloudflare runtime: the Worker, Hono, core and a
// real Postgres through a Hyperdrive binding. The links are made by the real link builder. Needs
// a migrated Postgres: set DATABASE_URL (see `pnpm test:db`).

// Made-up values.
const SECRET = "example-secret-0123456789-abcdefghijkl";
const OLD_SECRET = "old-example-secret-9876543210-zyxwvutsr";
const BASE_URL = "https://links.example.com";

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
  // Read the body before the connection closes, then let the Worker finish.
  const copy = response.clone();
  await copy.text();
  await Promise.all(pending);
  return response;
}

const linkFor = (messageId: string, secret = SECRET) =>
  buildUnsubscribeLink({ baseUrl: BASE_URL, secret }, messageId);

describe("the unsubscribe page in the Worker", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("with a bad setup", () => {
    it("answers 500 with a plain page when the secret is missing, and says nothing about why", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request(`${BASE_URL}/unsubscribe/msg_example.abc`),
        makeEnv({ UNSUBSCRIBE_SECRET: undefined }),
      );
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const html = await response.text();
      expect(html).not.toContain("UNSUBSCRIBE_SECRET");
      expect(String(log.mock.calls[0]?.[0])).toContain("UNSUBSCRIBE_SECRET");
    });

    it("answers 500 for a short secret and never repeats it", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request(`${BASE_URL}/unsubscribe/msg_example.abc`),
        makeEnv({ UNSUBSCRIBE_SECRET: "short-secret-1234" }),
      );
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("short-secret-1234");
      expect(String(log.mock.calls[0]?.[0])).not.toContain("short-secret-1234");
    });

    it("answers 500 when the HYPERDRIVE binding is missing", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request(`${BASE_URL}/unsubscribe/msg_example.abc`),
        makeEnv({ HYPERDRIVE: undefined }),
      );
      expect(response.status).toBe(500);
      expect(String(log.mock.calls[0]?.[0])).toContain("HYPERDRIVE");
    });

    it("does not stop the API: the API still answers its own 'not set up' for its own setting", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(
        new Request("https://api.example.test/v1/emails", { method: "POST" }),
        makeEnv({ UNSUBSCRIBE_SECRET: undefined }),
      );
      // MAX_REQUEST_BYTES is not set in this test, so the API answers its own JSON error.
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.text()).toContain("server_misconfigured");
    });
  });

  describe("which paths belong to the page", () => {
    it("answers the bare /unsubscribe path with the HTML invalid page, not the API's JSON", async () => {
      for (const path of ["/unsubscribe", "/unsubscribe/"]) {
        const response = await call(new Request(`${BASE_URL}${path}`), makeEnv());
        expect(response.status).toBe(404);
        expect(response.headers.get("content-type")).toContain("text/html");
      }
    });

    it("leaves a path that only starts with the same letters to the API", async () => {
      const response = await call(
        new Request("https://api.example.test/unsubscribed-people"),
        makeEnv({ MAX_REQUEST_BYTES: "100000" }),
      );
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.text()).toContain("not_found");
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
    let b = "";
    let domainA = "";
    let domainB = "";
    let counter = 0;

    async function makeEmail(accountId: string, domainId: string, address?: string) {
      const to = address ?? `reader${++counter}@example.org`;
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: to, subscriptionStatus: "subscribed" })
        .returning();
      if (!contact) throw new Error("Setup failed.");
      const [message] = await db
        .insert(messages)
        .values({
          accountId,
          domainId,
          contactId: contact.id,
          stream: "marketing",
          fromAddress: "news@verified.example.com",
          fromName: "Example Shop",
          subject: "Our news",
          status: "sent",
        })
        .returning({ id: messages.id });
      if (!message) throw new Error("Setup failed.");
      return { messageId: message.id, contactId: contact.id, address: to };
    }
    const suppressionsOf = (accountId: string) =>
      db.select().from(suppressions).where(eq(suppressions.accountId, accountId));
    const contactOf = async (id: string) =>
      (await db.select().from(contacts).where(eq(contacts.id, id)))[0];

    beforeAll(async () => {
      const rows = await db
        .insert(accounts)
        .values([{ name: "Example Unsubscribe Page A" }, { name: "Example Unsubscribe Page B" }])
        .returning();
      for (const row of rows) accountIds.push(row.id);
      a = accountIds[0] ?? "";
      b = accountIds[1] ?? "";
      const domainRows = await db
        .insert(domains)
        .values([
          { accountId: a, name: "verified.example.com", status: "verified" },
          { accountId: b, name: "other.example.com", status: "verified" },
        ])
        .returning();
      domainA = domainRows[0]?.id ?? "";
      domainB = domainRows[1]?.id ?? "";
    });

    afterAll(async () => {
      for (const id of accountIds) {
        await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
        await db.delete(suppressions).where(eq(suppressions.accountId, id));
        await db.delete(messages).where(eq(messages.accountId, id));
        await db.delete(contacts).where(eq(contacts.accountId, id));
        await db.delete(domains).where(eq(domains.accountId, id));
        await db.delete(accounts).where(eq(accounts.id, id));
      }
      await close();
    });

    it("GET shows the confirm page and changes nothing", async () => {
      const email = await makeEmail(a, domainA);
      const response = await call(new Request(await linkFor(email.messageId)), makeEnv());
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("Example Shop");
      expect(html).not.toContain(email.address);
      expect(await suppressionsOf(a)).toEqual([]);
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("subscribed");
    });

    it("POST unsubscribes: marketing only, the contact is marked, the log has IDs only", async () => {
      const email = await makeEmail(a, domainA);
      const response = await call(
        new Request(await linkFor(email.messageId), { method: "POST" }),
        makeEnv(),
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("You are unsubscribed");

      expect(await suppressionsOf(a)).toMatchObject([
        { email: email.address, reason: "unsubscribe", scope: "marketing" },
      ]);
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("unsubscribed");
      const log = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, a));
      expect(log.length).toBeGreaterThan(0);
      expect(JSON.stringify(log)).not.toContain(email.address);
    });

    it("POST with the one-click body of a mail program works the same", async () => {
      const email = await makeEmail(a, domainA);
      const response = await call(
        new Request(await linkFor(email.messageId), {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "List-Unsubscribe=One-Click",
        }),
        makeEnv(),
      );
      expect(response.status).toBe(200);
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("unsubscribed");
    });

    it("a second POST is safe and gives the same answer", async () => {
      const email = await makeEmail(a, domainA);
      const link = await linkFor(email.messageId);
      const first = await call(new Request(link, { method: "POST" }), makeEnv());
      const second = await call(new Request(link, { method: "POST" }), makeEnv());
      expect(second.status).toBe(first.status);
      expect((await suppressionsOf(a)).filter((row) => row.email === email.address)).toHaveLength(
        1,
      );
    });

    it("a link made with an old secret works while it is in the list (D-026)", async () => {
      const email = await makeEmail(a, domainA);
      const link = await linkFor(email.messageId, OLD_SECRET);
      const refused = await call(new Request(link, { method: "POST" }), makeEnv());
      expect(refused.status).toBe(404);
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("subscribed");

      const accepted = await call(
        new Request(link, { method: "POST" }),
        makeEnv({ UNSUBSCRIBE_PREVIOUS_SECRETS: JSON.stringify([OLD_SECRET]) }),
      );
      expect(accepted.status).toBe(200);
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("unsubscribed");
    });

    it("a changed link does nothing and gives the same page as a missing email", async () => {
      const email = await makeEmail(a, domainA);
      const link = await linkFor(email.messageId);
      const changed = await call(new Request(`${link}x`, { method: "POST" }), makeEnv());
      const gone = await call(
        new Request(await linkFor("msg_doesnotexist000000000000"), { method: "POST" }),
        makeEnv(),
      );
      expect(changed.status).toBe(404);
      expect(gone.status).toBe(404);
      expect(await changed.text()).toBe(await gone.text());
      expect((await contactOf(email.contactId))?.subscriptionStatus).toBe("subscribed");
    });

    it("keeps accounts apart: the same address in another account stays subscribed", async () => {
      const shared = `shared${++counter}@example.org`;
      const inA = await makeEmail(a, domainA, shared);
      const inB = await makeEmail(b, domainB, shared);
      await call(new Request(await linkFor(inA.messageId), { method: "POST" }), makeEnv());
      expect((await contactOf(inA.contactId))?.subscriptionStatus).toBe("unsubscribed");
      expect((await contactOf(inB.contactId))?.subscriptionStatus).toBe("subscribed");
      expect(await suppressionsOf(b)).toEqual([]);
    });

    it("a password reset still reaches an unsubscribed address (CLAUDE.md, hard rule 3)", async () => {
      const email = await makeEmail(a, domainA);
      await call(new Request(await linkFor(email.messageId), { method: "POST" }), makeEnv());
      const sent = await sendTransactional(
        db,
        {
          accountId: a,
          actor: { type: "system" },
          from: "hello@verified.example.com",
          to: email.address,
          subject: "Reset your password",
          text: "Use this link to reset it.",
        },
        { bodies: createR2BodyStore(env.BODIES) },
      );
      expect(sent.ok).toBe(true);
    });

    it("answers a path that is not a link with the invalid page and never touches the database", async () => {
      const email = await makeEmail(a, domainA);
      const response = await call(new Request(`${BASE_URL}/unsubscribe/`), makeEnv());
      expect(response.status).toBe(404);
      expect(
        (
          await db
            .select()
            .from(contacts)
            .where(and(eq(contacts.accountId, a), eq(contacts.id, email.contactId)))
        )[0]?.subscriptionStatus,
      ).toBe("subscribed");
    });

    it("sends the lock-down headers from the real Worker", async () => {
      const email = await makeEmail(a, domainA);
      const response = await call(new Request(await linkFor(email.messageId)), makeEnv());
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    });
  });
});
