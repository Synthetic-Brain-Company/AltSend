import {
  accounts,
  activityLogEntries,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getMessageAs } from "./get-message.js";
import { listMessagesAs } from "./list-messages.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

// An email says which broadcast it belongs to (D-119): its `broadcastId`, or null for a
// transactional email. It is the link between "the emails of one broadcast" and the email itself.
describe("broadcastId on an email", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let accountId = "";
  let broadcastId = "";
  let marketingId = "";
  let transactionalId = "";
  let caller: KeyCaller;
  let other: KeyCaller;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Link A" }, { name: "Example Link B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    accountId = accountIds[0] ?? "";
    const otherAccountId = accountIds[1] ?? "";
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: "link.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId,
        domainId: domain.id,
        fromEmail: "news@link.example.com",
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId,
        name: "December news",
        senderId: sender.id,
        subject: "News",
        bodyText: "Hello.",
        status: "sending",
      })
      .returning();
    if (!broadcast) throw new Error("Setup failed.");
    broadcastId = broadcast.id;
    const people = await db
      .insert(contacts)
      .values([
        { accountId, email: "one@example.org" },
        { accountId, email: "two@example.org" },
      ])
      .returning();
    const [first, second] = people;
    if (!first || !second) throw new Error("Setup failed.");
    const base = {
      accountId,
      domainId: domain.id,
      fromAddress: "news@link.example.com",
      subject: "News",
    };
    const [marketing] = await db
      .insert(messages)
      .values({ ...base, contactId: first.id, stream: "marketing", broadcastId })
      .returning();
    const [transactional] = await db
      .insert(messages)
      .values({ ...base, contactId: second.id, stream: "transactional" })
      .returning();
    if (!marketing || !transactional) throw new Error("Setup failed.");
    marketingId = marketing.id;
    transactionalId = transactional.id;
    caller = { kind: "key", accountId, keyId: "key_example", scopes: ["emails:read"] };
    other = { ...caller, accountId: otherAccountId };
  });

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("is the broadcast ID on a broadcast email, when one email is read", async () => {
    const result = await getMessageAs(db, caller, { messageId: marketingId });
    expect(result.ok && result.message.broadcastId).toBe(broadcastId);
  });

  it("is null on a transactional email, when one email is read", async () => {
    const result = await getMessageAs(db, caller, { messageId: transactionalId });
    expect(result.ok && result.message.broadcastId).toBeNull();
  });

  it("is in the list too: the ID for the broadcast email and null for the other", async () => {
    const result = await listMessagesAs(db, caller, { limit: 100 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byId = new Map(result.messages.map((item) => [item.id, item.broadcastId]));
    expect(byId.get(marketingId)).toBe(broadcastId);
    expect(byId.get(transactionalId)).toBeNull();
  });

  it("is in the list of a stream filter: the marketing list names its broadcast", async () => {
    const result = await listMessagesAs(db, caller, { stream: "marketing", limit: 100 });
    expect(result.ok && result.messages.map((item) => item.broadcastId)).toEqual([broadcastId]);
  });

  it("does not show the broadcast ID to another account", async () => {
    const read = await getMessageAs(db, other, { messageId: marketingId });
    expect(read).toMatchObject({ ok: false, error: { code: "message_not_found" } });
    const list = await listMessagesAs(db, other, { limit: 100 });
    expect(list).toMatchObject({ ok: true, messages: [] });
  });

  it("does not change the email when it is read", async () => {
    const before = await db.select().from(messages).where(eq(messages.id, marketingId));
    await getMessageAs(db, caller, { messageId: marketingId });
    await listMessagesAs(db, caller, { limit: 100 });
    expect(await db.select().from(messages).where(eq(messages.id, marketingId))).toEqual(before);
  });
});
