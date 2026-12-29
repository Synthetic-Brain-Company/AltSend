import { env } from "cloudflare:workers";
import { createApiKey } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  broadcasts,
  contacts,
  createDb,
  domains,
  emailEvents,
  inArray,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "./index.js";

// The `broadcastId` filter in the real Cloudflare runtime: the Worker, Hono, core and a real
// Postgres through a Hyperdrive binding (D-110). Needs a migrated Postgres: set DATABASE_URL.

const hyperdrive = (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;

function makeEnv() {
  return {
    BODIES: env.BODIES,
    HYPERDRIVE: hyperdrive,
    MAX_REQUEST_BYTES: "100000",
  } as unknown as Parameters<typeof worker.fetch>[1];
}

async function get(path: string, secret: string) {
  const ctx = {
    waitUntil: () => {},
    passThroughException: () => {},
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`https://api.example.test${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${secret}` },
    }),
    makeEnv(),
    ctx,
  );
  return { status: response.status, body: JSON.parse(await response.text()) as unknown };
}

type Page = {
  data: { id: string; status?: string; messageId?: string }[];
  nextCursor: string | null;
};

describe("the broadcastId filter in the Worker", () => {
  if (hyperdrive === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(hyperdrive.connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let broadcastId = "";
  let otherBroadcastId = "";
  const messageIds: string[] = [];
  let readKey = "";
  let otherKey = "";
  let noScopeKey = "";

  const makeKey = async (id: string, scopes: string[]) => {
    const result = await createApiKey(db, {
      accountId: id,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!result.ok) throw new Error("Setup failed.");
    return result.key.secret;
  };

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Filter Door A" }, { name: "Example Filter Door B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    const accountId = accountIds[0] ?? "";
    const otherAccountId = accountIds[1] ?? "";
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `filter-${run}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const [one, two] = await db
      .insert(broadcasts)
      .values(
        ["One", "Two"].map((name) => ({
          accountId,
          name,
          senderId: sender.id,
          subject: "News",
          bodyText: "Hello.",
          status: "sending" as const,
        })),
      )
      .returning();
    if (!one || !two) throw new Error("Setup failed.");
    broadcastId = one.id;
    otherBroadcastId = two.id;
    const plan = [
      { broadcast: one.id, status: "delivered" as const },
      { broadcast: one.id, status: "failed" as const },
      { broadcast: two.id, status: "sent" as const },
      { broadcast: null, status: "sent" as const },
    ];
    for (const [index, item] of plan.entries()) {
      const [contact] = await db
        .insert(contacts)
        .values({ accountId, email: `filter${index}-${run}@example.org` })
        .returning();
      if (!contact) throw new Error("Setup failed.");
      const [message] = await db
        .insert(messages)
        .values({
          accountId,
          domainId: domain.id,
          contactId: contact.id,
          stream: item.broadcast === null ? "transactional" : "marketing",
          fromAddress: sender.fromEmail,
          subject: "News",
          status: item.status,
          ...(item.broadcast === null ? {} : { broadcastId: item.broadcast }),
        })
        .returning({ id: messages.id });
      if (!message) throw new Error("Setup failed.");
      messageIds.push(message.id);
      await db.insert(emailEvents).values({
        accountId,
        messageId: message.id,
        type: "delivered",
        sourceEventId: `filter-${run}-${index}`,
        occurredAt: new Date(),
      });
    }
    readKey = await makeKey(accountId, ["emails:read"]);
    noScopeKey = await makeKey(accountId, ["broadcasts:read"]);
    otherKey = await makeKey(otherAccountId, ["emails:read"]);
  });

  afterAll(async () => {
    await db.delete(emailEvents).where(inArray(emailEvents.accountId, accountIds));
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("lists only the emails of the broadcast, and with a status", async () => {
    const all = await get(`/v1/emails?broadcastId=${broadcastId}`, readKey);
    expect(all.status).toBe(200);
    const page = all.body as Page;
    expect(page.data.map((m) => m.id).sort()).toEqual([messageIds[0], messageIds[1]].sort());
    const failed = await get(`/v1/emails?broadcastId=${broadcastId}&status=failed`, readKey);
    expect((failed.body as Page).data.map((m) => m.id)).toEqual([messageIds[1]]);
  });

  it("lists only the events of the emails of the broadcast", async () => {
    const answer = await get(`/v1/events?broadcastId=${broadcastId}`, readKey);
    expect(answer.status).toBe(200);
    expect((answer.body as Page).data.map((e) => e.messageId).sort()).toEqual(
      [messageIds[0], messageIds[1]].sort(),
    );
    const second = await get(`/v1/events?broadcastId=${otherBroadcastId}`, readKey);
    expect((second.body as Page).data.map((e) => e.messageId)).toEqual([messageIds[2]]);
  });

  it("counts only the emails and events of the broadcast", async () => {
    const answer = await get(
      `/v1/stats?broadcastId=${broadcastId}&since=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString().slice(0, 19))}Z&until=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString().slice(0, 19))}Z`,
      readKey,
    );
    expect(answer.status).toBe(200);
    const stats = answer.body as {
      emails: { total: number; byStatus: Record<string, number> };
      events: { total: number };
    };
    expect(stats.emails.total).toBe(2);
    expect(stats.emails.byStatus).toMatchObject({ delivered: 1, failed: 1, sent: 0 });
    expect(stats.events.total).toBe(2);
  });

  it("gives another account nothing for this broadcast, and the same as for an unknown one", async () => {
    const theirs = await get(`/v1/emails?broadcastId=${broadcastId}`, otherKey);
    const unknown = await get(`/v1/emails?broadcastId=bct_${"z".repeat(24)}`, otherKey);
    expect(theirs.status).toBe(200);
    expect(theirs.body).toEqual(unknown.body);
    expect((theirs.body as Page).data).toEqual([]);
    const events = await get(`/v1/events?broadcastId=${broadcastId}`, otherKey);
    expect((events.body as Page).data).toEqual([]);
  });

  it("refuses a bad ID, a key without the scope, and a wrong key", async () => {
    expect((await get("/v1/emails?broadcastId=nonsense", readKey)).status).toBe(400);
    expect((await get(`/v1/emails?broadcastId=${broadcastId}`, noScopeKey)).status).toBe(403);
    expect((await get(`/v1/emails?broadcastId=${broadcastId}`, "sk_wrong")).status).toBe(401);
  });
});
