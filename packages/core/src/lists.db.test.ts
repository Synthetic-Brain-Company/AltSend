import {
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  approvalRequests,
  broadcasts,
  consents,
  contacts,
  createDb,
  type Db,
  domains,
  eq,
  inArray,
  listMembers,
  lists,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { deleteContactAs } from "./contact-changes.js";
import {
  addListContactsAs,
  createListAs,
  deleteListAs,
  getListAs,
  listListContactsAs,
  listListsAs,
  MAX_LIST_ADD,
  MAX_LIST_NAME_LENGTH,
  removeListContactAs,
  renameListAs,
} from "./lists.js";
import type { PersonCaller } from "./person-caller.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["lists:write", "lists:read", "contacts:read", "contacts:delete"];

describe("lists", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function makeKey(
    accountId: string,
    scopes: ApiKeyScope[],
    controls: Record<string, unknown> = {},
  ): Promise<KeyCaller> {
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
      ...controls,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return auth.caller;
  }

  async function setup(
    options: { scopes?: ApiKeyScope[]; controls?: Record<string, unknown> } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Lists ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const key = await makeKey(account.id, options.scopes ?? ALL, options.controls);
    return { accountId: account.id, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  async function makeList(s: Setup, name = "Example list") {
    const made = await createListAs(db, s.key, { name });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    return made.list;
  }

  async function makeContacts(s: Setup, n: number, tag: string) {
    const rows = Array.from({ length: n }, (_, i) => ({
      accountId: s.accountId,
      email: `${tag}${i}-${run}@example.org`,
    }));
    return db.insert(contacts).values(rows).returning();
  }

  async function approve(s: Setup, approvalId: string) {
    const result = await decideApprovalAs(db, person(s.accountId), {
      approvalId,
      decision: "approve",
    });
    if (!result.ok) throw new Error("Setup failed.");
  }

  const wrap = <T extends object>(target: T, replace: Record<string, unknown>): T =>
    new Proxy(target, {
      get(t, prop) {
        if (typeof prop === "string" && prop in replace) return replace[prop];
        const value = Reflect.get(t, prop);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });

  async function actions(accountId: string) {
    const found = await db
      .select({ action: activityLogEntries.action })
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    return found
      .map((row) => row.action)
      .filter((action) => action.startsWith("list."))
      .sort();
  }
  const members = async (listId: string) =>
    db.select().from(listMembers).where(eq(listMembers.listId, listId));

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(lists).where(inArray(lists.accountId, accountIds));
      await db.delete(consents).where(inArray(consents.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("createListAs", () => {
    it("needs the lists:write scope", async () => {
      const s = await setup({ scopes: ["lists:read"] });
      const result = await createListAs(db, s.key, { name: "News" });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("stops a key that used its daily limit", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      await makeList(s, "One");
      const result = await createListAs(db, s.key, { name: "Two" });
      expect(result).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
    });

    it("refuses a name that is empty, too long, or has a line break or a direction mark", async () => {
      const s = await setup();
      for (const name of [
        "   ",
        "x".repeat(MAX_LIST_NAME_LENGTH + 1),
        "a\nb",
        "a\u0007b",
        "a\u202eb",
        "a\u2067b",
        "a\u007fb",
        "a\u0085b",
      ]) {
        const result = await createListAs(db, s.key, { name });
        expect(result).toMatchObject({ ok: false, error: { code: "invalid_list", field: "name" } });
      }
      expect(await db.select().from(lists).where(eq(lists.accountId, s.accountId))).toEqual([]);
    });

    it("accepts the longest name, and keeps the trimmed name", async () => {
      const s = await setup();
      const long = await createListAs(db, s.key, { name: "x".repeat(MAX_LIST_NAME_LENGTH) });
      expect(long).toMatchObject({ ok: true, created: true });
      const trimmed = await createListAs(db, s.key, { name: "  Customers  " });
      expect(trimmed).toMatchObject({ ok: true, list: { name: "Customers", memberCount: 0 } });
    });

    it("makes a list with an ID, and logs it once", async () => {
      const s = await setup();
      const result = await createListAs(db, s.key, { name: "Customers" });
      expect(result).toMatchObject({ ok: true, created: true, list: { name: "Customers" } });
      if (!result.ok) return;
      expect(result.list.id).toMatch(/^lst_[0-9A-Za-z]{24}$/);
      expect(await actions(s.accountId)).toEqual(["list.created"]);
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.accountId, s.accountId),
            eq(activityLogEntries.action, "list.created"),
          ),
        );
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "list",
        targetId: result.list.id,
      });
    });

    it("finds the list with the same name, in any case, and logs nothing more", async () => {
      const s = await setup();
      const first = await makeList(s, "Customers");
      const again = await createListAs(db, s.key, { name: " CUSTOMERS " });
      expect(again).toMatchObject({ ok: true, created: false, list: { id: first.id } });
      expect(await actions(s.accountId)).toEqual(["list.created"]);
    });

    it("gives back the list of this account when another account has a list with the same name", async () => {
      const a = await setup();
      const b = await setup();
      await makeList(b, "Customers");
      const mine = await makeList(a, "Customers");
      const again = await createListAs(db, a.key, { name: "customers" });
      expect(again).toMatchObject({ ok: true, created: false, list: { id: mine.id } });
    });

    it("lets two accounts use the same name", async () => {
      const a = await setup();
      const b = await setup();
      const one = await makeList(a, "Customers");
      const two = await makeList(b, "Customers");
      expect(one.id).not.toBe(two.id);
    });

    it("makes one list when two calls with the same name run at once", async () => {
      const s = await setup();
      const results = await Promise.all([
        createListAs(db, s.key, { name: "Race" }),
        createListAs(db, s.key, { name: "race" }),
        createListAs(db, s.key, { name: "RACE" }),
      ]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect(new Set(results.map((r) => (r.ok ? r.list.id : ""))).size).toBe(1);
      expect(results.filter((r) => r.ok && r.created)).toHaveLength(1);
    });
  });

  describe("listListsAs and getListAs", () => {
    it("needs the lists:read scope", async () => {
      const s = await setup({ scopes: ["lists:write"] });
      expect(await listListsAs(db, s.key, {})).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      expect(await getListAs(db, s.key, { listId: "lst_abcdefghijklmnopqrstuvwx" })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });

    it("lists newest first, with the member count, and pages with a cursor", async () => {
      const s = await setup();
      const one = await makeList(s, "One");
      const two = await makeList(s, "Two");
      const three = await makeList(s, "Three");
      const people = await makeContacts(s, 2, "lc");
      await addListContactsAs(db, s.key, { listId: two.id, contactIds: people.map((p) => p.id) });
      const first = await listListsAs(db, s.key, { limit: 2 });
      expect(first).toMatchObject({ ok: true });
      if (!first.ok) return;
      expect(first.lists.map((l) => l.id)).toEqual([three.id, two.id]);
      expect(first.lists[1]?.memberCount).toBe(2);
      expect(Object.keys(first.lists[0] ?? {}).sort()).toEqual([
        "createdAt",
        "id",
        "memberCount",
        "name",
        "updatedAt",
      ]);
      expect(first.nextCursor).not.toBeNull();
      const second = await listListsAs(db, s.key, { limit: 2, cursor: first.nextCursor ?? "" });
      expect(second).toMatchObject({ ok: true, nextCursor: null });
      expect(second.ok && second.lists.map((l) => l.id)).toEqual([one.id]);
    });

    it("answers a bad limit and a bad cursor", async () => {
      const s = await setup();
      expect(await listListsAs(db, s.key, { limit: 0 })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit" },
      });
      expect(await listListsAs(db, s.key, { cursor: "nope" })).toMatchObject({
        ok: false,
        error: { code: "invalid_cursor" },
      });
    });

    it("filters by time and shows only its own account", async () => {
      const s = await setup();
      const other = await setup();
      const mine = await makeList(s, "Mine");
      await makeList(other, "Theirs");
      const future = new Date(Date.now() + 60_000);
      const past = new Date(Date.now() - 60_000);
      const all = await listListsAs(db, s.key, { since: past, until: future });
      expect(all.ok && all.lists.map((l) => l.id)).toEqual([mine.id]);
      const none = await listListsAs(db, s.key, { since: future });
      expect(none.ok && none.lists).toEqual([]);
      const before = await listListsAs(db, s.key, { until: past });
      expect(before.ok && before.lists).toEqual([]);
    });

    it("reads one list, and answers not found for a bad ID, an unknown ID and another account", async () => {
      const s = await setup();
      const other = await setup();
      const mine = await makeList(s, "Mine");
      const theirs = await makeList(other, "Theirs");
      expect(await getListAs(db, s.key, { listId: mine.id })).toMatchObject({
        ok: true,
        list: { id: mine.id, name: "Mine", memberCount: 0 },
      });
      for (const listId of ["nope", "lst_000000000000000000000000", theirs.id]) {
        expect(await getListAs(db, s.key, { listId })).toMatchObject({
          ok: false,
          error: { code: "list_not_found", field: "id" },
        });
      }
    });
  });

  describe("renameListAs", () => {
    it("needs the lists:write scope and checks the limit", async () => {
      const s = await setup({
        scopes: ["lists:write", "lists:read"],
        controls: { dailyWriteLimit: 1 },
      });
      const list = await makeList(s, "Old");
      const limited = await renameListAs(db, s.key, { listId: list.id, name: "New" });
      expect(limited).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      const reader = await setup({ scopes: ["lists:read"] });
      const denied = await renameListAs(db, reader.key, {
        listId: "lst_abcdefghijklmnopqrstuvwx",
        name: "New",
      });
      expect(denied).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("checks the name and the ID", async () => {
      const s = await setup();
      const list = await makeList(s, "Old");
      expect(await renameListAs(db, s.key, { listId: list.id, name: " " })).toMatchObject({
        ok: false,
        error: { code: "invalid_list", field: "name" },
      });
      expect(await renameListAs(db, s.key, { listId: "nope", name: "New" })).toMatchObject({
        ok: false,
        error: { code: "list_not_found" },
      });
    });

    it("renames, logs, and keeps the members", async () => {
      const s = await setup();
      const list = await makeList(s, "Old");
      const [one] = await makeContacts(s, 1, "rn");
      if (!one) throw new Error("Setup failed.");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [one.id] });
      const result = await renameListAs(db, s.key, { listId: list.id, name: " New " });
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        list: { id: list.id, name: "New", memberCount: 1 },
      });
      expect(await actions(s.accountId)).toEqual([
        "list.contacts_added",
        "list.created",
        "list.renamed",
      ]);
    });

    it("moves updatedAt on a rename and keeps createdAt", async () => {
      const s = await setup();
      const list = await makeList(s, "Old");
      await new Promise((resolve) => setTimeout(resolve, 15));
      const result = await renameListAs(db, s.key, { listId: list.id, name: "New" });
      if (!result.ok) throw new Error("Setup failed.");
      expect(result.list.createdAt).toEqual(list.createdAt);
      expect(result.list.updatedAt.getTime()).toBeGreaterThan(list.updatedAt.getTime());
    });

    it("writes nothing when the name is the same, and counts a change of case as a change", async () => {
      const s = await setup();
      const list = await makeList(s, "News");
      const same = await renameListAs(db, s.key, { listId: list.id, name: "News" });
      expect(same).toMatchObject({ ok: true, changed: false });
      expect(await actions(s.accountId)).toEqual(["list.created"]);
      const upper = await renameListAs(db, s.key, { listId: list.id, name: "NEWS" });
      expect(upper).toMatchObject({ ok: true, changed: true, list: { name: "NEWS" } });
    });

    it("refuses a name that another list has, in any case, but not in another account", async () => {
      const s = await setup();
      const other = await setup();
      await makeList(s, "Taken");
      const list = await makeList(s, "Mine");
      await makeList(other, "Free");
      expect(await renameListAs(db, s.key, { listId: list.id, name: "tAKEN" })).toMatchObject({
        ok: false,
        error: { code: "list_name_taken", field: "name" },
      });
      expect(await renameListAs(db, s.key, { listId: list.id, name: "Free" })).toMatchObject({
        ok: true,
        changed: true,
      });
    });

    it("does not rename a list of another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other, "Theirs");
      const result = await renameListAs(db, s.key, { listId: theirs.id, name: "Mine now" });
      expect(result).toMatchObject({ ok: false, error: { code: "list_not_found" } });
      expect(await getListAs(db, other.key, { listId: theirs.id })).toMatchObject({
        ok: true,
        list: { name: "Theirs" },
      });
    });
  });

  describe("addListContactsAs", () => {
    it("needs the lists:write scope and checks the limit", async () => {
      const s = await setup({
        scopes: ["lists:write", "lists:read"],
        controls: { dailyWriteLimit: 1 },
      });
      const list = await makeList(s, "L");
      const [one] = await makeContacts(s, 1, "al");
      if (!one) throw new Error("Setup failed.");
      expect(
        await addListContactsAs(db, s.key, { listId: list.id, contactIds: [one.id] }),
      ).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
      const reader = await setup({ scopes: ["lists:read"] });
      expect(
        await addListContactsAs(db, reader.key, { listId: list.id, contactIds: [one.id] }),
      ).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("refuses an empty call and a call with too many IDs", async () => {
      const s = await setup();
      const list = await makeList(s);
      for (const contactIds of [[], Array.from({ length: MAX_LIST_ADD + 1 }, () => "ctc_x")]) {
        expect(await addListContactsAs(db, s.key, { listId: list.id, contactIds })).toMatchObject({
          ok: false,
          error: { code: "invalid_list_members", field: "contactIds" },
        });
      }
    });

    it("accepts exactly the most IDs in one call", async () => {
      const s = await setup();
      const list = await makeList(s);
      const people = await makeContacts(s, MAX_LIST_ADD, "mx");
      const result = await addListContactsAs(db, s.key, {
        listId: list.id,
        contactIds: people.map((p) => p.id),
      });
      expect(result).toEqual({ ok: true, added: MAX_LIST_ADD, existing: 0 });
    });

    it("names the place of an ID that is not a contact, and adds nothing", async () => {
      const s = await setup();
      const other = await setup();
      const list = await makeList(s);
      const [mine] = await makeContacts(s, 1, "mi");
      const [theirs] = await makeContacts(other, 1, "th");
      if (!mine || !theirs) throw new Error("Setup failed.");
      for (const [ids, place] of [
        [[mine.id, "nope"], 1],
        [[mine.id, theirs.id], 1],
        [[theirs.id, mine.id], 0],
        [[mine.id, "ctc_000000000000000000000000"], 1],
      ] as const) {
        const result = await addListContactsAs(db, s.key, {
          listId: list.id,
          contactIds: [...ids],
        });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "contact_not_found", field: `contactIds.${place}` },
        });
      }
      expect(await members(list.id)).toEqual([]);
    });

    it("adds the contacts, counts each once, and is safe to repeat", async () => {
      const s = await setup();
      const list = await makeList(s);
      const people = await makeContacts(s, 3, "ad");
      const ids = people.map((p) => p.id);
      const first = await addListContactsAs(db, s.key, {
        listId: list.id,
        contactIds: [...ids, ids[0] ?? ""],
      });
      expect(first).toEqual({ ok: true, added: 3, existing: 0 });
      const again = await addListContactsAs(db, s.key, {
        listId: list.id,
        contactIds: ids.slice(0, 2),
      });
      expect(again).toEqual({ ok: true, added: 0, existing: 2 });
      const more = await addListContactsAs(db, s.key, { listId: list.id, contactIds: ids });
      expect(more).toEqual({ ok: true, added: 0, existing: 3 });
      expect(await members(list.id)).toHaveLength(3);
    });

    it("logs one entry for the call, and none when nothing was added", async () => {
      const s = await setup();
      const list = await makeList(s);
      const people = await makeContacts(s, 2, "lg");
      const ids = people.map((p) => p.id);
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: ids });
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: ids });
      expect(await actions(s.accountId)).toEqual(["list.contacts_added", "list.created"]);
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.accountId, s.accountId),
            eq(activityLogEntries.action, "list.contacts_added"),
          ),
        );
      expect(entry).toMatchObject({ actorType: "key", targetType: "list", targetId: list.id });
      expect(JSON.stringify(entry)).not.toContain("@");
    });

    it("answers list_not_found for a bad ID, an unknown list and a list of another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      const [mine] = await makeContacts(s, 1, "nf");
      if (!mine) throw new Error("Setup failed.");
      for (const listId of ["nope", "lst_000000000000000000000000", theirs.id]) {
        expect(await addListContactsAs(db, s.key, { listId, contactIds: [mine.id] })).toMatchObject(
          {
            ok: false,
            error: { code: "list_not_found" },
          },
        );
      }
      expect(await members(theirs.id)).toEqual([]);
    });

    it("does not change a status and adds no consent", async () => {
      const s = await setup();
      const list = await makeList(s);
      const people = await makeContacts(s, 2, "st");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: people.map((p) => p.id) });
      const saved = await db.select().from(contacts).where(eq(contacts.accountId, s.accountId));
      expect(saved.every((row) => row.subscriptionStatus === "never_subscribed")).toBe(true);
      expect(await db.select().from(consents).where(eq(consents.accountId, s.accountId))).toEqual(
        [],
      );
    });
  });

  describe("removeListContactAs", () => {
    it("needs the lists:write scope and checks the limit", async () => {
      const s = await setup({ scopes: ["lists:write"], controls: { dailyWriteLimit: 1 } });
      const list = await makeList(s);
      expect(
        await removeListContactAs(db, s.key, {
          listId: list.id,
          contactId: "ctc_abcdefghijklmnopqrstuvwx",
        }),
      ).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      const reader = await setup({ scopes: ["lists:read"] });
      expect(
        await removeListContactAs(db, reader.key, {
          listId: list.id,
          contactId: "ctc_abcdefghijklmnopqrstuvwx",
        }),
      ).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    });

    it("takes a contact off, keeps the contact, logs it, and is safe to repeat", async () => {
      const s = await setup();
      const list = await makeList(s);
      const people = await makeContacts(s, 2, "rm");
      const [one, two] = people;
      if (!one || !two) throw new Error("Setup failed.");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [one.id, two.id] });
      const first = await removeListContactAs(db, s.key, { listId: list.id, contactId: one.id });
      expect(first).toEqual({ ok: true, removed: true });
      const again = await removeListContactAs(db, s.key, { listId: list.id, contactId: one.id });
      expect(again).toEqual({ ok: true, removed: false });
      expect((await members(list.id)).map((m) => m.contactId)).toEqual([two.id]);
      expect(await db.select().from(contacts).where(eq(contacts.id, one.id))).toHaveLength(1);
      expect((await actions(s.accountId)).filter((a) => a === "list.contact_removed")).toHaveLength(
        1,
      );
    });

    it("takes a contact off this list only, and keeps it on the other lists", async () => {
      const s = await setup();
      const one = await makeList(s, "One");
      const two = await makeList(s, "Two");
      const [person1] = await makeContacts(s, 1, "ol");
      if (!person1) throw new Error("Setup failed.");
      await addListContactsAs(db, s.key, { listId: one.id, contactIds: [person1.id] });
      await addListContactsAs(db, s.key, { listId: two.id, contactIds: [person1.id] });
      await removeListContactAs(db, s.key, { listId: one.id, contactId: person1.id });
      expect(await members(one.id)).toEqual([]);
      expect((await members(two.id)).map((m) => m.contactId)).toEqual([person1.id]);
    });

    it("answers not found for a bad contact ID, a bad list ID, and a list of another account", async () => {
      const s = await setup();
      const other = await setup();
      const list = await makeList(s);
      const theirs = await makeList(other);
      expect(
        await removeListContactAs(db, s.key, { listId: list.id, contactId: "nope" }),
      ).toMatchObject({
        ok: false,
        error: { code: "contact_not_found", field: "contactId" },
      });
      expect(
        await removeListContactAs(db, s.key, {
          listId: "nope",
          contactId: "ctc_abcdefghijklmnopqrstuvwx",
        }),
      ).toMatchObject({ ok: false, error: { code: "list_not_found" } });
      expect(
        await removeListContactAs(db, s.key, {
          listId: theirs.id,
          contactId: "ctc_abcdefghijklmnopqrstuvwx",
        }),
      ).toMatchObject({ ok: false, error: { code: "list_not_found" } });
    });

    it("does not remove a link of another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      const [person1] = await makeContacts(other, 1, "ot");
      if (!person1) throw new Error("Setup failed.");
      await addListContactsAs(db, other.key, { listId: theirs.id, contactIds: [person1.id] });
      const result = await removeListContactAs(db, s.key, {
        listId: theirs.id,
        contactId: person1.id,
      });
      expect(result).toMatchObject({ ok: false, error: { code: "list_not_found" } });
      expect(await members(theirs.id)).toHaveLength(1);
    });
  });

  describe("listListContactsAs", () => {
    it("needs the lists:read scope and the contacts:read scope", async () => {
      const noContacts = await setup({ scopes: ["lists:read"] });
      const noLists = await setup({ scopes: ["contacts:read"] });
      const id = "lst_abcdefghijklmnopqrstuvwx";
      expect(await listListContactsAs(db, noContacts.key, { listId: id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope", message: expect.stringContaining("contacts:read") },
      });
      expect(await listListContactsAs(db, noLists.key, { listId: id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope", message: expect.stringContaining("lists:read") },
      });
    });

    it("lists the contacts of one list, newest link first, with their status, and pages", async () => {
      const s = await setup();
      const list = await makeList(s);
      const otherList = await makeList(s, "Other");
      const people = await makeContacts(s, 3, "lcn");
      const [a, b, c] = people;
      if (!a || !b || !c) throw new Error("Setup failed.");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [a.id] });
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [b.id] });
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [c.id] });
      await addListContactsAs(db, s.key, { listId: otherList.id, contactIds: [a.id] });
      const first = await listListContactsAs(db, s.key, { listId: list.id, limit: 2 });
      expect(first).toMatchObject({ ok: true });
      if (!first.ok) return;
      expect(first.contacts.map((x) => x.id)).toEqual([c.id, b.id]);
      expect(first.contacts[0]).toEqual({
        id: c.id,
        email: c.email,
        subscriptionStatus: "never_subscribed",
      });
      const second = await listListContactsAs(db, s.key, {
        listId: list.id,
        limit: 2,
        cursor: first.nextCursor ?? "",
      });
      expect(second.ok && second.contacts.map((x) => x.id)).toEqual([a.id]);
      expect(second.ok && second.nextCursor).toBeNull();
    });

    it("answers not found for a bad ID and for another account, and a bad limit", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      expect(await listListContactsAs(db, s.key, { listId: "nope" })).toMatchObject({
        ok: false,
        error: { code: "list_not_found" },
      });
      expect(await listListContactsAs(db, s.key, { listId: theirs.id })).toMatchObject({
        ok: false,
        error: { code: "list_not_found" },
      });
      const mine = await makeList(s);
      expect(await listListContactsAs(db, s.key, { listId: mine.id, limit: 101 })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit" },
      });
    });
  });

  describe("deleteListAs", () => {
    it("needs the lists:write scope and checks the limit", async () => {
      const reader = await setup({ scopes: ["lists:read"] });
      expect(
        await deleteListAs(db, reader.key, { listId: "lst_abcdefghijklmnopqrstuvwx" }),
      ).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      const s = await setup({ scopes: ["lists:write"], controls: { dailyWriteLimit: 1 } });
      const list = await makeList(s);
      expect(await deleteListAs(db, s.key, { listId: list.id })).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });

    it("answers not found for a bad ID, an unknown ID and another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      for (const listId of ["nope", "lst_000000000000000000000000", theirs.id]) {
        expect(await deleteListAs(db, s.key, { listId })).toMatchObject({
          ok: false,
          error: { code: "list_not_found" },
        });
      }
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
      expect(await db.select().from(lists).where(eq(lists.id, theirs.id))).toHaveLength(1);
    });

    it("asks a person first, and deletes nothing", async () => {
      const s = await setup();
      const list = await makeList(s, "Customers");
      const people = await makeContacts(s, 2, "dl");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: people.map((p) => p.id) });
      const result = await deleteListAs(db, s.key, { listId: list.id });
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending", listId: list.id });
      expect(await db.select().from(lists).where(eq(lists.id, list.id))).toHaveLength(1);
      expect(await members(list.id)).toHaveLength(2);
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(request).toMatchObject({
        kind: "delete_data",
        subjectType: "list",
        subjectId: list.id,
        status: "pending",
        requestedByType: "key",
      });
      expect(request?.summary).toBe(
        'Delete the list "Customers" and its 2 links to contacts. The contacts stay.',
      );
      expect(request?.summary).not.toContain("@");
      expect(await actions(s.accountId)).not.toContain("list.deleted");
    });

    it("gives the same request when it is asked again", async () => {
      const s = await setup();
      const list = await makeList(s);
      const first = await deleteListAs(db, s.key, { listId: list.id });
      const again = await deleteListAs(db, s.key, { listId: list.id });
      expect(again).toEqual(first);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toHaveLength(1);
    });

    it("refuses a key in the mode blocked without saving a request", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      const list = await makeList(s);
      expect(await deleteListAs(db, s.key, { listId: list.id })).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("deletes after a person approved: the list and its links go, the contacts stay, once", async () => {
      const s = await setup();
      const list = await makeList(s);
      const people = await makeContacts(s, 2, "dd");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: people.map((p) => p.id) });
      const asked = await deleteListAs(db, s.key, { listId: list.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const done = await deleteListAs(db, s.key, { listId: list.id });
      expect(done).toEqual({ ok: true, outcome: "deleted", listId: list.id });
      expect(await db.select().from(lists).where(eq(lists.id, list.id))).toEqual([]);
      expect(await members(list.id)).toEqual([]);
      expect(
        await db.select().from(contacts).where(eq(contacts.accountId, s.accountId)),
      ).toHaveLength(2);
      const [used] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(used?.usedAt).not.toBeNull();
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.accountId, s.accountId),
            eq(activityLogEntries.action, "list.deleted"),
          ),
        );
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "list",
        targetId: list.id,
      });
      expect(await deleteListAs(db, s.key, { listId: list.id })).toMatchObject({
        ok: false,
        error: { code: "list_not_found" },
      });
    });

    it("does not use an approval for another list", async () => {
      const s = await setup();
      const one = await makeList(s, "One");
      const two = await makeList(s, "Two");
      const asked = await deleteListAs(db, s.key, { listId: one.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteListAs(db, s.key, { listId: two.id })).toMatchObject({
        ok: true,
        outcome: "approval_pending",
      });
      expect(await db.select().from(lists).where(eq(lists.id, two.id))).toHaveLength(1);
    });

    it("does not use an approval of another account", async () => {
      const s = await setup();
      const other = await setup();
      const mine = await makeList(s, "Same");
      const theirs = await makeList(other, "Same");
      const asked = await deleteListAs(db, s.key, { listId: mine.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteListAs(db, other.key, { listId: theirs.id })).toMatchObject({
        ok: true,
        outcome: "approval_pending",
      });
      expect(await db.select().from(lists).where(eq(lists.id, theirs.id))).toHaveLength(1);
    });

    describe("a list that a broadcast uses", () => {
      async function makeBroadcast(s: Setup, listId: string) {
        const [domain] = await db
          .insert(domains)
          .values({
            accountId: s.accountId,
            name: `ls${counter}-${run}.example.com`,
            status: "verified",
          })
          .returning();
        if (!domain) throw new Error("Setup failed.");
        const [sender] = await db
          .insert(senderIdentities)
          .values({
            accountId: s.accountId,
            domainId: domain.id,
            fromEmail: `news@${domain.name}`,
            fromName: "Example",
          })
          .returning();
        if (!sender) throw new Error("Setup failed.");
        await db.insert(broadcasts).values({
          accountId: s.accountId,
          name: "Example",
          senderId: sender.id,
          subject: "Example",
          bodyText: "Hello.",
          listId,
        });
      }

      it("keeps the list, and does not ask a person", async () => {
        const s = await setup();
        const list = await makeList(s);
        await makeBroadcast(s, list.id);
        expect(await deleteListAs(db, s.key, { listId: list.id })).toMatchObject({
          ok: false,
          error: { code: "list_in_use", field: "id" },
        });
        expect(
          await db
            .select()
            .from(approvalRequests)
            .where(eq(approvalRequests.accountId, s.accountId)),
        ).toEqual([]);
      });

      it("keeps the list and the approval when a broadcast appears just after the yes", async () => {
        const s = await setup();
        const list = await makeList(s);
        const asked = await deleteListAs(db, s.key, { listId: list.id });
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        await approve(s, asked.approvalId);
        const racing = wrap(db, {
          transaction: async (run: Parameters<Db["transaction"]>[0]) => {
            await makeBroadcast(s, list.id);
            return db.transaction(run);
          },
        });
        expect(await deleteListAs(racing, s.key, { listId: list.id })).toMatchObject({
          ok: false,
          error: { code: "list_in_use" },
        });
        expect(await db.select().from(lists).where(eq(lists.id, list.id))).toHaveLength(1);
        const [kept] = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, asked.approvalId));
        expect(kept).toMatchObject({ status: "approved", usedAt: null });
      });
    });

    it("asks nothing when the list is deleted at the same moment", async () => {
      const s = await setup();
      const list = await makeList(s);
      const racing = wrap(db, {
        transaction: async (run: Parameters<Db["transaction"]>[0]) => {
          const outcome = await db.transaction(run);
          await db.delete(lists).where(eq(lists.id, list.id));
          return outcome;
        },
      });
      expect(await deleteListAs(racing, s.key, { listId: list.id })).toMatchObject({
        ok: false,
        error: { code: "list_not_found" },
      });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });
  });

  describe("a contact that is on a list", () => {
    it("can be deleted: the link goes with it, and the list stays", async () => {
      const s = await setup();
      const list = await makeList(s);
      const [one] = await makeContacts(s, 1, "cd");
      if (!one) throw new Error("Setup failed.");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [one.id] });
      const asked = await deleteContactAs(db, s.key, { contactId: one.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteContactAs(db, s.key, { contactId: one.id })).toMatchObject({
        ok: true,
        outcome: "deleted",
      });
      expect(await members(list.id)).toEqual([]);
      expect(await db.select().from(lists).where(eq(lists.id, list.id))).toHaveLength(1);
    });
  });
});
