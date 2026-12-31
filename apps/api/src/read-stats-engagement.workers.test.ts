import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The include option of GET /v1/stats in the real Cloudflare runtime: the Worker, Hono, core and a
// real Postgres through a Hyperdrive binding (D-145). Needs a migrated Postgres: set DATABASE_URL
// (see `pnpm test:db`).

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    TRANSACTIONAL_QUEUE: {
      send: async () => {
        throw new Error("The stats route must not queue.");
      },
    },
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function get(path: string, secret?: string) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: "GET",
      headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  const text = await response.text();
  await Promise.all(pending);
  return { status: response.status, text };
}

const WINDOW = "?since=2026-12-10T00:00:00Z&until=2026-12-20T00:00:00Z";
const ZERO = { opened: 0, clicked: 0, likelyMachineOpened: 0, likelyMachineClicked: 0 };

describe("GET /v1/stats with include=engagement in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  let readerA = { id: "", secret: "" };
  let senderA = { id: "", secret: "" };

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

  async function addOpen(accountId: string, domainId: string, contactId: string, machine: boolean) {
    const [message] = await db
      .insert(messages)
      .values({
        accountId,
        domainId,
        contactId,
        stream: "marketing",
        fromAddress: `hello@engagement-${tag}.example.com`,
        subject: "Example",
        status: "delivered",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    await db.insert(emailEvents).values({
      accountId,
      messageId: message.id,
      type: "opened",
      sourceEventId: `stats-engagement-door-${tag}-${++counter}`,
      occurredAt: new Date("2026-12-12T09:00:00Z"),
      likelyMachine: machine,
    });
  }

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([
        { name: "Example Stats Engagement Door A" },
        { name: "Example Stats Engagement Door B" },
      ])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    const [a, b] = [accountIds[0] ?? "", accountIds[1] ?? ""];
    for (const accountId of [a, b]) {
      const [domain] = await db
        .insert(domains)
        .values({
          accountId,
          name: `engagement-${tag}-${++counter}.example.com`,
          status: "verified",
        })
        .returning();
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: `engagement-${tag}-${++counter}@example.org` })
        .returning();
      if (!domain || !contact) throw new Error("Setup failed.");
      if (accountId === a) {
        await addOpen(a, domain.id, contact.id, false);
        await addOpen(a, domain.id, contact.id, true);
      } else {
        for (let i = 0; i < 3; i++) await addOpen(b, domain.id, contact.id, false);
      }
    }
    readerA = await makeKey(a, ["emails:read"]);
    senderA = await makeKey(a, ["emails:send"]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("counts the opens of this account only, and keeps programs apart", async () => {
    const answer = await get(`/v1/stats${WINDOW}&include=engagement`, readerA.secret);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text).engagement).toEqual({
      ...ZERO,
      opened: 1,
      likelyMachineOpened: 1,
    });
  });

  it("gives each day and each stream the same field", async () => {
    const answer = await get(
      `/v1/stats${WINDOW}&include=engagement&interval=day&groupBy=stream`,
      readerA.secret,
    );
    const body = JSON.parse(answer.text) as {
      days: { day: string; engagement: typeof ZERO }[];
      byStream: Record<string, { engagement: typeof ZERO }>;
    };
    expect(body.days).toHaveLength(10);
    expect(body.days.find((d) => d.day === "2026-12-12")?.engagement.opened).toBe(1);
    expect(body.days.find((d) => d.day === "2026-12-13")?.engagement).toEqual(ZERO);
    expect(body.byStream.marketing?.engagement.opened).toBe(1);
    expect(body.byStream.transactional?.engagement).toEqual(ZERO);
  });

  it("keeps the old shape without include, and refuses a key without emails:read", async () => {
    const plain = JSON.parse((await get(`/v1/stats${WINDOW}`, readerA.secret)).text);
    expect(Object.keys(plain).sort()).toEqual(["emails", "events", "since", "until"]);
    expect((await get(`/v1/stats${WINDOW}&include=engagement`, senderA.secret)).status).toBe(403);
    const bad = await get(`/v1/stats${WINDOW}&include=opens`, readerA.secret);
    expect(bad.status).toBe(400);
    expect(bad.text).toContain("invalid_request");
  });
});
