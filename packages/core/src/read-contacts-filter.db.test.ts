import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  inArray,
  listMembers,
  lists,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { listContactsAs } from "./read-contacts.js";

// The `listId` and `blocked` filters of the contact list (D-112). Needs a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const RUN = Math.random().toString(36).slice(2, 8);
type Reason = "bounce" | "complaint" | "manual" | "unsubscribe";

describe("the listId and blocked filters of listContactsAs (D-112)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Contact Filter ${RUN} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }
  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["contacts:read"],
  ): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });
  async function addList(accountId: string) {
    const [list] = await db
      .insert(lists)
      .values({ accountId, name: `Example list ${++counter}` })
      .returning();
    if (!list) throw new Error("Setup failed.");
    return list.id;
  }
  async function addContact(
    accountId: string,
    options: { listIds?: string[]; blocked?: Reason } = {},
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({ accountId, email: `filter${RUN}${++counter}@example.org` })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    for (const listId of options.listIds ?? []) {
      await db.insert(listMembers).values({ accountId, listId, contactId: contact.id });
    }
    if (options.blocked !== undefined) {
      await db.insert(suppressions).values({
        accountId,
        email: contact.email,
        reason: options.blocked,
        scope: options.blocked === "unsubscribe" ? "marketing" : "all",
      });
    }
    return contact.id;
  }
  async function ids(accountId: string, input: Parameters<typeof listContactsAs>[2]) {
    const result = await listContactsAs(db, caller(accountId), input);
    if (!result.ok) throw new Error(`The list failed: ${result.error.code}`);
    return result.contacts.map((c) => c.id);
  }

  afterAll(async () => {
    await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
    await db.delete(lists).where(inArray(lists.accountId, accountIds));
    await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  describe("listId", () => {
    it("gives only the contacts on that list", async () => {
      const accountId = await makeAccount();
      const one = await addList(accountId);
      const two = await addList(accountId);
      const a = await addContact(accountId, { listIds: [one] });
      const b = await addContact(accountId, { listIds: [one, two] });
      const c = await addContact(accountId, { listIds: [two] });
      await addContact(accountId);
      expect((await ids(accountId, { listId: one })).sort()).toEqual([a, b].sort());
      expect((await ids(accountId, { listId: two })).sort()).toEqual([b, c].sort());
    });

    it("gives a contact once, even when it is on many lists", async () => {
      const accountId = await makeAccount();
      const one = await addList(accountId);
      const two = await addList(accountId);
      const a = await addContact(accountId, { listIds: [one, two] });
      expect(await ids(accountId, { listId: one })).toEqual([a]);
    });

    it("gives nothing for an empty list, and for a list that does not exist", async () => {
      const accountId = await makeAccount();
      const empty = await addList(accountId);
      await addContact(accountId);
      expect(await ids(accountId, { listId: empty })).toEqual([]);
      expect(await ids(accountId, { listId: `lst_${"z".repeat(24)}` })).toEqual([]);
    });

    it("gives nothing for a list of another account, the same as for one that does not exist", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const theirList = await addList(theirs);
      await addContact(theirs, { listIds: [theirList] });
      await addContact(mine);
      expect(await ids(mine, { listId: theirList })).toEqual([]);
    });

    it("works with the subscription status and the time", async () => {
      const accountId = await makeAccount();
      const list = await addList(accountId);
      const a = await addContact(accountId, { listIds: [list] });
      await addContact(accountId, { listIds: [list] });
      expect(await ids(accountId, { listId: list, subscriptionStatus: "subscribed" })).toEqual([]);
      expect(
        (await ids(accountId, { listId: list, subscriptionStatus: "never_subscribed" })).length,
      ).toBe(2);
      const future = new Date(Date.now() + 86_400_000);
      expect(await ids(accountId, { listId: list, since: future })).toEqual([]);
      expect(await ids(accountId, { listId: list, until: future })).toContain(a);
    });

    it("pages through the contacts of one list, with no gap and no repeat", async () => {
      const accountId = await makeAccount();
      const list = await addList(accountId);
      for (let i = 0; i < 5; i++) await addContact(accountId, { listIds: [list] });
      await addContact(accountId);
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 6; page++) {
        const result = await listContactsAs(db, caller(accountId), {
          listId: list,
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The list failed.");
        seen.push(...result.contacts.map((c) => c.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
    });
  });

  describe("blocked", () => {
    it("true gives only contacts blocked for all mail, and false gives the others", async () => {
      const accountId = await makeAccount();
      const bounced = await addContact(accountId, { blocked: "bounce" });
      const complained = await addContact(accountId, { blocked: "complaint" });
      const manual = await addContact(accountId, { blocked: "manual" });
      const plain = await addContact(accountId);
      expect((await ids(accountId, { blocked: true })).sort()).toEqual(
        [bounced, complained, manual].sort(),
      );
      expect(await ids(accountId, { blocked: false })).toEqual([plain]);
    });

    it("does not count an unsubscribe, because it blocks marketing only", async () => {
      const accountId = await makeAccount();
      const unsubscribed = await addContact(accountId, { blocked: "unsubscribe" });
      expect(await ids(accountId, { blocked: true })).toEqual([]);
      expect(await ids(accountId, { blocked: false })).toEqual([unsubscribed]);
    });

    it("looks at the blocks of this account only", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const email = `shared${RUN}@example.org`;
      const [mineContact] = await db
        .insert(contacts)
        .values({ accountId: mine, email })
        .returning();
      await db.insert(contacts).values({ accountId: theirs, email });
      await db
        .insert(suppressions)
        .values({ accountId: theirs, email, reason: "manual", scope: "all" });
      expect(await ids(mine, { blocked: true })).toEqual([]);
      expect(await ids(mine, { blocked: false })).toEqual([mineContact?.id]);
    });

    it("works with the list filter", async () => {
      const accountId = await makeAccount();
      const list = await addList(accountId);
      const blocked = await addContact(accountId, { listIds: [list], blocked: "manual" });
      const fine = await addContact(accountId, { listIds: [list] });
      await addContact(accountId, { blocked: "manual" });
      expect(await ids(accountId, { listId: list, blocked: true })).toEqual([blocked]);
      expect(await ids(accountId, { listId: list, blocked: false })).toEqual([fine]);
    });
  });

  it("gives all contacts when neither filter is used", async () => {
    const accountId = await makeAccount();
    const list = await addList(accountId);
    await addContact(accountId, { listIds: [list] });
    await addContact(accountId, { blocked: "manual" });
    await addContact(accountId);
    expect(await ids(accountId, {})).toHaveLength(3);
  });

  it("still needs the contacts:read scope", async () => {
    const accountId = await makeAccount();
    const result = await listContactsAs(db, caller(accountId, ["emails:read"]), {
      listId: `lst_${"a".repeat(24)}`,
    });
    expect(!result.ok && result.error.code).toBe("missing_scope");
  });
});
