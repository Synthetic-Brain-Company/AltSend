import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  sql,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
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

// The tag filter, and the reply-to and tags in the email views (D-134).
describe("emails with a reply-to and tags", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example List Tag ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  const caller = (setup: Setup): KeyCaller => ({
    kind: "key",
    accountId: setup.accountId,
    keyId: "key_example",
    scopes: ["emails:read"],
  });

  async function addMessage(setup: Setup, options: { tags?: string[]; replyTo?: string } = {}) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: `person${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        ...(options.tags === undefined ? {} : { tags: options.tags }),
        ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return message.id;
  }

  const idsFor = async (setup: Setup, tag: string, limit?: number) => {
    const result = await listMessagesAs(db, caller(setup), {
      tag,
      ...(limit === undefined ? {} : { limit }),
    });
    if (!result.ok) throw new Error(`The list failed: ${result.error.code}`);
    return result.messages.map((message) => message.id).sort();
  };

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives only the emails that have the tag", async () => {
    const setup = await makeAccount();
    const receipt = await addMessage(setup, { tags: ["receipt"] });
    const both = await addMessage(setup, { tags: ["order", "receipt"] });
    await addMessage(setup, { tags: ["order"] });
    await addMessage(setup);
    expect(await idsFor(setup, "receipt")).toEqual([receipt, both].sort());
  });

  it("matches the whole tag and the exact case, never a part", async () => {
    const setup = await makeAccount();
    await addMessage(setup, { tags: ["Receipt", "receipts", "pre-receipt"] });
    expect(await idsFor(setup, "receipt")).toEqual([]);
    expect(await idsFor(setup, "Receipt")).toHaveLength(1);
  });

  it("reads a tag as a value, never as SQL or a pattern", async () => {
    const setup = await makeAccount();
    await addMessage(setup, { tags: ["receipt"] });
    for (const tag of ["%", "rece%", "' or 1=1 --", "{receipt}", "receipt\"}'"]) {
      expect(await idsFor(setup, tag)).toEqual([]);
    }
  });

  it("never gives another account's emails", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    await addMessage(theirs, { tags: ["receipt"] });
    expect(await idsFor(mine, "receipt")).toEqual([]);
  });

  it("works with paging", async () => {
    const setup = await makeAccount();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push(await addMessage(setup, { tags: ["batch"] }));
    await addMessage(setup, { tags: ["other"] });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const page = await listMessagesAs(db, caller(setup), {
        tag: "batch",
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!page.ok) throw new Error("The page failed.");
      seen.push(...page.messages.map((message) => message.id));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect([...seen].sort()).toEqual([...made].sort());
  });

  it("gives the reply-to and the tags in the list and when one email is read", async () => {
    const setup = await makeAccount();
    const id = await addMessage(setup, { tags: ["receipt", "order"], replyTo: "help@example.com" });
    const plain = await addMessage(setup);

    const list = await listMessagesAs(db, caller(setup), {});
    if (!list.ok) throw new Error("The list failed.");
    const item = list.messages.find((message) => message.id === id);
    expect(item).toMatchObject({ replyTo: "help@example.com", tags: ["receipt", "order"] });
    expect(list.messages.find((message) => message.id === plain)).toMatchObject({
      replyTo: null,
      tags: [],
    });

    const one = await getMessageAs(db, caller(setup), { messageId: id });
    expect(one.ok && one.message).toMatchObject({
      replyTo: "help@example.com",
      tags: ["receipt", "order"],
    });
  });

  it("refuses more than 5 tags and a reply-to in capital letters at the database", async () => {
    const setup = await makeAccount();
    await expect(addMessage(setup, { tags: ["a", "b", "c", "d", "e", "f"] })).rejects.toThrow();
    await expect(addMessage(setup, { replyTo: "Help@Example.com" })).rejects.toThrow();
    // A direct update is refused too.
    const id = await addMessage(setup);
    await expect(
      db.execute(sql`update messages set tags = array['a','b','c','d','e','f'] where id = ${id}`),
    ).rejects.toThrow();
  });
});
