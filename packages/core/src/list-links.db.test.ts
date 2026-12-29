import {
  accounts,
  activityLogEntries,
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
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import {
  createBroadcastDraftAs,
  getBroadcastAs,
  requestBroadcastSendAs,
  updateBroadcastDraftAs,
} from "./broadcasts.js";
import { IMPORT_APPROVAL_THRESHOLD, importContactsAs } from "./contact-changes.js";
import { addListContactsAs, createListAs } from "./lists.js";
import type { PersonCaller } from "./person-caller.js";

// A list on a broadcast and a list on an import (D-103). Needs a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = [
  "broadcasts:write",
  "broadcasts:read",
  "lists:write",
  "lists:read",
  "contacts:write",
  "contacts:subscribe",
];

describe("a list on a broadcast and on an import", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function setup(scopes: ApiKeyScope[] = ALL, controls: Record<string, unknown> = {}) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example List Links ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `ll${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes,
      ...controls,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { accountId: account.id, sender, key: auth.caller as KeyCaller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });
  const draft = (s: Setup, extra: Record<string, unknown> = {}) => ({
    name: "December news",
    senderId: s.sender.id,
    subject: "What is new",
    bodyText: "Hello.",
    ...extra,
  });
  async function makeList(s: Setup, name = "Customers") {
    const made = await createListAs(db, s.key, { name });
    if (!made.ok) throw new Error("Setup failed.");
    return made.list;
  }
  async function makeContact(s: Setup, tag: string, status: "subscribed" | "never_subscribed") {
    const [row] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `${tag}-${run}-${counter}@example.org`,
        subscriptionStatus: status,
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }
  const wrap = <T extends object>(target: T, replace: Record<string, unknown>): T =>
    new Proxy(target, {
      get(t, prop) {
        if (typeof prop === "string" && prop in replace) return replace[prop];
        const value = Reflect.get(t, prop);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(lists).where(inArray(lists.accountId, accountIds));
      await db.delete(consents).where(inArray(consents.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("a broadcast draft", () => {
    it("has no list unless one is given", async () => {
      const s = await setup();
      const made = await createBroadcastDraftAs(db, s.key, draft(s));
      expect(made).toMatchObject({ ok: true, broadcast: { listId: null } });
    });

    it("keeps the list that is given, and shows it when it is read", async () => {
      const s = await setup();
      const list = await makeList(s);
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: list.id }));
      expect(made).toMatchObject({ ok: true, broadcast: { listId: list.id } });
      if (!made.ok) return;
      const read = await getBroadcastAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(read).toMatchObject({ ok: true, broadcast: { listId: list.id } });
    });

    it("accepts null as no list", async () => {
      const s = await setup();
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: null }));
      expect(made).toMatchObject({ ok: true, broadcast: { listId: null } });
    });

    it("refuses a list that is not there, is in another account, or is not an ID, and saves nothing", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      for (const listId of ["nope", "lst_000000000000000000000000", theirs.id]) {
        const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId }));
        expect(made).toMatchObject({
          ok: false,
          error: { code: "list_not_found", field: "listId" },
        });
      }
      expect(
        await db.select().from(broadcasts).where(eq(broadcasts.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("a repeat with the same Idempotency-Key gives the first draft, list and all", async () => {
      const s = await setup();
      const list = await makeList(s);
      const first = await createBroadcastDraftAs(
        db,
        s.key,
        draft(s, { listId: list.id, idempotencyKey: "k1" }),
      );
      const again = await createBroadcastDraftAs(
        db,
        s.key,
        draft(s, { listId: list.id, idempotencyKey: "k1" }),
      );
      expect(again).toMatchObject({ ok: true, created: false });
      expect(again.ok && first.ok && again.broadcast.id).toBe(first.ok && first.broadcast.id);
    });

    it("sets, changes and clears the list with a new revision each time", async () => {
      const s = await setup();
      const one = await makeList(s, "One");
      const two = await makeList(s, "Two");
      const made = await createBroadcastDraftAs(db, s.key, draft(s));
      if (!made.ok) throw new Error("Setup failed.");
      const id = made.broadcast.id;
      const set = await updateBroadcastDraftAs(db, s.key, { broadcastId: id, listId: one.id });
      expect(set).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { listId: one.id, revision: 2 },
      });
      const moved = await updateBroadcastDraftAs(db, s.key, { broadcastId: id, listId: two.id });
      expect(moved).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { listId: two.id, revision: 3 },
      });
      const cleared = await updateBroadcastDraftAs(db, s.key, { broadcastId: id, listId: null });
      expect(cleared).toMatchObject({
        ok: true,
        changed: true,
        broadcast: { listId: null, revision: 4 },
      });
    });

    it("writes nothing and keeps the revision when the list is the same", async () => {
      const s = await setup();
      const list = await makeList(s);
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: list.id }));
      if (!made.ok) throw new Error("Setup failed.");
      const same = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: made.broadcast.id,
        listId: list.id,
      });
      expect(same).toMatchObject({ ok: true, changed: false, broadcast: { revision: 1 } });
      const noList = await createBroadcastDraftAs(db, s.key, draft(s));
      if (!noList.ok) throw new Error("Setup failed.");
      const stillNone = await updateBroadcastDraftAs(db, s.key, {
        broadcastId: noList.broadcast.id,
        listId: null,
      });
      expect(stillNone).toMatchObject({ ok: true, changed: false, broadcast: { revision: 1 } });
    });

    it("refuses a bad list on a change, and leaves the draft as it was", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      const made = await createBroadcastDraftAs(db, s.key, draft(s));
      if (!made.ok) throw new Error("Setup failed.");
      for (const listId of ["nope", "lst_000000000000000000000000", theirs.id]) {
        const result = await updateBroadcastDraftAs(db, s.key, {
          broadcastId: made.broadcast.id,
          listId,
        });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "list_not_found", field: "listId" },
        });
      }
      const read = await getBroadcastAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(read).toMatchObject({ ok: true, broadcast: { listId: null, revision: 1 } });
    });

    it("counts a list as a change in the error text of an empty change", async () => {
      const s = await setup();
      const made = await createBroadcastDraftAs(db, s.key, draft(s));
      if (!made.ok) throw new Error("Setup failed.");
      const result = await updateBroadcastDraftAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_broadcast", message: expect.stringContaining("listId") },
      });
    });
  });

  describe("asking to send a broadcast to a list", () => {
    it("counts only the people on the list who opted in and are not suppressed", async () => {
      const s = await setup();
      const list = await makeList(s, "Customers");
      const onList = await makeContact(s, "a", "subscribed");
      const never = await makeContact(s, "b", "never_subscribed");
      const blocked = await makeContact(s, "c", "subscribed");
      await makeContact(s, "d", "subscribed"); // opted in, but not on the list
      await db.insert(suppressions).values({
        accountId: s.accountId,
        email: blocked.email,
        reason: "unsubscribe",
        scope: "marketing",
      });
      await addListContactsAs(db, s.key, {
        listId: list.id,
        contactIds: [onList.id, never.id, blocked.id],
      });
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: list.id }));
      if (!made.ok) throw new Error("Setup failed.");
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(asked).toMatchObject({ ok: true, recipients: 1 });
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(request?.summary).toBe(
        'Send the broadcast "December news" (version 1) to 1 person who opted in on the list "Customers".',
      );
      expect(request?.summary).not.toContain("@");
    });

    it("does not count a person who is on another list only", async () => {
      const s = await setup();
      const one = await makeList(s, "One");
      const two = await makeList(s, "Two");
      const a = await makeContact(s, "a", "subscribed");
      const b = await makeContact(s, "b", "subscribed");
      await addListContactsAs(db, s.key, { listId: one.id, contactIds: [a.id] });
      await addListContactsAs(db, s.key, { listId: two.id, contactIds: [b.id] });
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: one.id }));
      if (!made.ok) throw new Error("Setup failed.");
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(asked).toMatchObject({ ok: true, recipients: 1 });
    });

    it("counts everyone who opted in when there is no list", async () => {
      const s = await setup();
      await makeContact(s, "a", "subscribed");
      await makeContact(s, "b", "subscribed");
      const made = await createBroadcastDraftAs(db, s.key, draft(s));
      if (!made.ok) throw new Error("Setup failed.");
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(asked).toMatchObject({ ok: true, recipients: 2 });
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(request?.summary).toBe(
        'Send the broadcast "December news" (version 1) to 2 people who opted in.',
      );
    });

    it("refuses when nobody on the list opted in, even if others did", async () => {
      const s = await setup();
      const list = await makeList(s);
      await makeContact(s, "a", "subscribed");
      const never = await makeContact(s, "b", "never_subscribed");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [never.id] });
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: list.id }));
      if (!made.ok) throw new Error("Setup failed.");
      const asked = await requestBroadcastSendAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(asked).toMatchObject({ ok: false, error: { code: "broadcast_no_recipients" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("does not count a contact of another account that has the same address", async () => {
      const s = await setup();
      const other = await setup();
      const list = await makeList(s);
      const mine = await makeContact(s, "a", "never_subscribed");
      await addListContactsAs(db, s.key, { listId: list.id, contactIds: [mine.id] });
      await makeContact(other, "a", "subscribed");
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: list.id }));
      if (!made.ok) throw new Error("Setup failed.");
      expect(
        await requestBroadcastSendAs(db, s.key, { broadcastId: made.broadcast.id }),
      ).toMatchObject({
        ok: false,
        error: { code: "broadcast_no_recipients" },
      });
    });

    it("asks for a new approval when the list changed, because it is a new revision", async () => {
      const s = await setup();
      const one = await makeList(s, "One");
      const two = await makeList(s, "Two");
      const a = await makeContact(s, "a", "subscribed");
      await addListContactsAs(db, s.key, { listId: one.id, contactIds: [a.id] });
      await addListContactsAs(db, s.key, { listId: two.id, contactIds: [a.id] });
      const made = await createBroadcastDraftAs(db, s.key, draft(s, { listId: one.id }));
      if (!made.ok) throw new Error("Setup failed.");
      const first = await requestBroadcastSendAs(db, s.key, { broadcastId: made.broadcast.id });
      if (!first.ok) throw new Error("Setup failed.");
      const approved = await decideApprovalAs(db, person(s.accountId), {
        approvalId: first.approvalId,
        decision: "approve",
      });
      expect(approved.ok).toBe(true);
      await updateBroadcastDraftAs(db, s.key, { broadcastId: made.broadcast.id, listId: two.id });
      const second = await requestBroadcastSendAs(db, s.key, { broadcastId: made.broadcast.id });
      expect(second).toMatchObject({ ok: true, created: true, approvalStatus: "pending" });
      expect(second.ok && second.approvalId).not.toBe(first.approvalId);
    });
  });

  describe("an import into a list", () => {
    it("needs the lists:write scope, and checks the list before anything else is written", async () => {
      const s = await setup(["contacts:write"]);
      const result = await importContactsAs(db, s.key, {
        contacts: [{ email: `a-${run}@example.org` }],
        listId: "lst_abcdefghijklmnopqrstuvwx",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(result.ok === false && result.error.message).toContain("lists:write");
      expect(await db.select().from(contacts).where(eq(contacts.accountId, s.accountId))).toEqual(
        [],
      );
    });

    it("refuses a list that is not there or is in another account, and imports nothing", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      for (const listId of ["nope", "lst_000000000000000000000000", theirs.id]) {
        const result = await importContactsAs(db, s.key, {
          contacts: [{ email: `a-${run}@example.org` }],
          listId,
        });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "list_not_found", field: "listId" },
        });
      }
      expect(await db.select().from(contacts).where(eq(contacts.accountId, s.accountId))).toEqual(
        [],
      );
      expect(
        await db.select().from(listMembers).where(eq(listMembers.accountId, other.accountId)),
      ).toEqual([]);
    });

    it("puts every imported contact on the list, new ones and old ones, and counts the new links", async () => {
      const s = await setup();
      const list = await makeList(s);
      const old = await makeContact(s, "old", "never_subscribed");
      const result = await importContactsAs(db, s.key, {
        contacts: [
          { email: old.email },
          { email: `n1-${run}-${counter}@example.org` },
          { email: `n2-${run}-${counter}@example.org` },
        ],
        listId: list.id,
      });
      expect(result).toMatchObject({
        ok: true,
        outcome: "imported",
        created: 2,
        existing: 1,
        addedToList: 3,
      });
      const links = await db.select().from(listMembers).where(eq(listMembers.listId, list.id));
      expect(links).toHaveLength(3);
      const again = await importContactsAs(db, s.key, {
        contacts: [{ email: old.email }, { email: `n1-${run}-${counter}@example.org` }],
        listId: list.id,
      });
      expect(again).toMatchObject({ ok: true, created: 0, existing: 2, addedToList: 0 });
      expect(
        await db.select().from(listMembers).where(eq(listMembers.listId, list.id)),
      ).toHaveLength(3);
    });

    it("gives addedToList 0 without a list, and puts nobody on any list", async () => {
      const s = await setup();
      await makeList(s);
      const result = await importContactsAs(db, s.key, {
        contacts: [{ email: `x-${run}-${counter}@example.org` }],
      });
      expect(result).toMatchObject({ ok: true, addedToList: 0 });
      expect(
        await db.select().from(listMembers).where(eq(listMembers.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("changes no consent: a list import without subscribe leaves people as never subscribed", async () => {
      const s = await setup();
      const list = await makeList(s);
      await importContactsAs(db, s.key, {
        contacts: [{ email: `x-${run}-${counter}@example.org` }],
        listId: list.id,
      });
      const saved = await db.select().from(contacts).where(eq(contacts.accountId, s.accountId));
      expect(saved.map((c) => c.subscriptionStatus)).toEqual(["never_subscribed"]);
      expect(await db.select().from(consents).where(eq(consents.accountId, s.accountId))).toEqual(
        [],
      );
    });

    it("skips a suppressed address with subscribe, and does not put it on the list", async () => {
      const s = await setup();
      const list = await makeList(s);
      const blockedEmail = `blocked-${run}-${counter}@example.org`;
      await db.insert(suppressions).values({
        accountId: s.accountId,
        email: blockedEmail,
        reason: "unsubscribe",
        scope: "marketing",
      });
      const result = await importContactsAs(db, s.key, {
        contacts: [{ email: blockedEmail }, { email: `fine-${run}-${counter}@example.org` }],
        subscribe: true,
        consentNote: "Signed up on the example form.",
        listId: list.id,
      });
      expect(result).toMatchObject({ ok: true, created: 1, skippedSuppressed: 1, addedToList: 1 });
      expect(
        await db.select().from(listMembers).where(eq(listMembers.listId, list.id)),
      ).toHaveLength(1);
    });

    it("skips an existing contact whose address is suppressed, and does not put it on the list", async () => {
      const s = await setup();
      const list = await makeList(s);
      const blocked = await makeContact(s, "blocked", "never_subscribed");
      await db.insert(suppressions).values({
        accountId: s.accountId,
        email: blocked.email,
        reason: "unsubscribe",
        scope: "marketing",
      });
      const fine = `fine-${run}-${counter}@example.org`;
      const result = await importContactsAs(db, s.key, {
        contacts: [{ email: blocked.email }, { email: fine }],
        subscribe: true,
        consentNote: "Signed up on the example form.",
        listId: list.id,
      });
      expect(result).toMatchObject({ ok: true, skippedSuppressed: 1, addedToList: 1 });
      const links = await db.select().from(listMembers).where(eq(listMembers.listId, list.id));
      expect(links).toHaveLength(1);
      expect(links.map((l) => l.contactId)).not.toContain(blocked.id);
    });

    it("puts only the contacts of this account on the list when another account has the same address", async () => {
      const s = await setup();
      const other = await setup();
      const list = await makeList(s);
      const email = `shared-${run}-${counter}@example.org`;
      await db.insert(contacts).values({ accountId: other.accountId, email });
      const result = await importContactsAs(db, s.key, { contacts: [{ email }], listId: list.id });
      expect(result).toMatchObject({ ok: true, created: 1, addedToList: 1 });
      const links = await db.select().from(listMembers).where(eq(listMembers.listId, list.id));
      expect(links).toHaveLength(1);
      expect(links[0]?.accountId).toBe(s.accountId);
      expect(
        await db.select().from(listMembers).where(eq(listMembers.accountId, other.accountId)),
      ).toEqual([]);
    });

    it("refuses a big import into a list that is not there, and saves no request", async () => {
      const s = await setup();
      const big = Array.from({ length: IMPORT_APPROVAL_THRESHOLD + 1 }, (_, i) => ({
        email: `nl${i}-${run}-${counter}@example.org`,
      }));
      const result = await importContactsAs(db, s.key, {
        contacts: big,
        listId: "lst_000000000000000000000000",
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "list_not_found", field: "listId" },
      });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("keeps nothing when the list is deleted at the same moment", async () => {
      const s = await setup();
      const list = await makeList(s);
      const racing = wrap(db, {
        transaction: async (body: Parameters<Db["transaction"]>[0]) => {
          await db.delete(lists).where(eq(lists.id, list.id));
          return db.transaction(body);
        },
      });
      const result = await importContactsAs(racing, s.key, {
        contacts: [{ email: `x-${run}-${counter}@example.org` }],
        listId: list.id,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "list_not_found", field: "listId" },
      });
      expect(await db.select().from(contacts).where(eq(contacts.accountId, s.accountId))).toEqual(
        [],
      );
    });

    describe("a big import", () => {
      const big = (n: number, tag: string) =>
        Array.from({ length: n }, (_, i) => ({
          email: `${tag}${i}-${run}-${counter}@example.org`,
        }));

      it("asks about this list, and an approval for another list does not count", async () => {
        const s = await setup();
        const one = await makeList(s, "One");
        const two = await makeList(s, "Two");
        const contactsToImport = big(IMPORT_APPROVAL_THRESHOLD + 1, "big");
        const asked = await importContactsAs(db, s.key, {
          contacts: contactsToImport,
          listId: one.id,
        });
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        const [saved] = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, asked.approvalId));
        expect(saved?.summary).toContain(`on the list ${one.id}`);
        expect(saved?.summary).not.toContain("@");
        const approved = await decideApprovalAs(db, person(s.accountId), {
          approvalId: asked.approvalId,
          decision: "approve",
        });
        expect(approved.ok).toBe(true);
        // Same addresses, other list: it asks again, and imports nothing.
        const other = await importContactsAs(db, s.key, {
          contacts: contactsToImport,
          listId: two.id,
        });
        expect(other).toMatchObject({ ok: true, outcome: "approval_pending" });
        // Same addresses, no list: it asks again too.
        const none = await importContactsAs(db, s.key, { contacts: contactsToImport });
        expect(none).toMatchObject({ ok: true, outcome: "approval_pending" });
        expect(await db.select().from(contacts).where(eq(contacts.accountId, s.accountId))).toEqual(
          [],
        );
        // The list that was approved imports, and puts everybody on it.
        const done = await importContactsAs(db, s.key, {
          contacts: contactsToImport,
          listId: one.id,
        });
        expect(done).toMatchObject({
          ok: true,
          outcome: "imported",
          created: IMPORT_APPROVAL_THRESHOLD + 1,
          addedToList: IMPORT_APPROVAL_THRESHOLD + 1,
        });
        expect(
          await db.select().from(listMembers).where(eq(listMembers.listId, one.id)),
        ).toHaveLength(IMPORT_APPROVAL_THRESHOLD + 1);
      });

      it("gives the approval back when the list is deleted just after the yes", async () => {
        const s = await setup();
        const list = await makeList(s);
        const contactsToImport = big(IMPORT_APPROVAL_THRESHOLD + 1, "big");
        const asked = await importContactsAs(db, s.key, {
          contacts: contactsToImport,
          listId: list.id,
        });
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        await decideApprovalAs(db, person(s.accountId), {
          approvalId: asked.approvalId,
          decision: "approve",
        });
        const racing = wrap(db, {
          transaction: async (body: Parameters<Db["transaction"]>[0]) => {
            await db.delete(lists).where(eq(lists.id, list.id));
            return db.transaction(body);
          },
        });
        const result = await importContactsAs(racing, s.key, {
          contacts: contactsToImport,
          listId: list.id,
        });
        expect(result).toMatchObject({ ok: false, error: { code: "list_not_found" } });
        expect(await db.select().from(contacts).where(eq(contacts.accountId, s.accountId))).toEqual(
          [],
        );
        const [kept] = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, asked.approvalId));
        expect(kept).toMatchObject({ status: "approved", usedAt: null });
      });
    });
  });
});
