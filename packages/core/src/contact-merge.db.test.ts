import {
  accounts,
  activityLogEntries,
  and,
  apiKeys,
  approvalRequests,
  consents,
  contacts,
  createDb,
  type Db,
  domains,
  eq,
  inArray,
  listMembers,
  lists,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { mergeContactsAs } from "./contact-changes.js";
import { MAX_ATTRIBUTES } from "./contact-details.js";
import type { PersonCaller } from "./person-caller.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["contacts:write", "contacts:delete"];

describe("mergeContactsAs", () => {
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
      .values({ name: `Example Contact Merge ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `cm${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const key = await makeKey(account.id, options.scopes ?? ALL, options.controls);
    return { accountId: account.id, domainId: domain.id, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  let people = 0;
  async function makeContact(
    s: Setup,
    details: {
      firstName?: string | null;
      lastName?: string | null;
      attributes?: Record<string, string>;
      subscriptionStatus?: "never_subscribed" | "subscribed" | "unsubscribed";
    } = {},
  ) {
    const [row] = await db
      .insert(contacts)
      .values({ accountId: s.accountId, email: `p${++people}-${run}@example.org`, ...details })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function makeList(s: Setup, name: string) {
    const [row] = await db
      .insert(lists)
      .values({ accountId: s.accountId, name: `${name} ${run}` })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }
  const putOn = (s: Setup, listId: string, contactId: string) =>
    db.insert(listMembers).values({ accountId: s.accountId, listId, contactId });
  const listsOf = async (contactId: string) =>
    (
      await db
        .select({ listId: listMembers.listId })
        .from(listMembers)
        .where(eq(listMembers.contactId, contactId))
    )
      .map((row) => row.listId)
      .sort();

  const read = async (id: string) => {
    const [row] = await db.select().from(contacts).where(eq(contacts.id, id));
    return row;
  };
  const approvals = (accountId: string) =>
    db.select().from(approvalRequests).where(eq(approvalRequests.accountId, accountId));

  async function approve(s: Setup, approvalId: string) {
    const result = await decideApprovalAs(db, person(s.accountId), {
      approvalId,
      decision: "approve",
    });
    if (!result.ok) throw new Error("Setup failed.");
  }

  // Asks, has a person approve, and gives back the approval ID.
  async function asked(s: Setup, contactId: string, intoId: string) {
    const result = await mergeContactsAs(db, s.key, { contactId, intoId });
    if (!result.ok || result.outcome !== "approval_pending") throw new Error("Setup failed.");
    return result.approvalId;
  }
  async function approved(s: Setup, contactId: string, intoId: string) {
    const approvalId = await asked(s, contactId, intoId);
    await approve(s, approvalId);
    return approvalId;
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
      .select({ action: activityLogEntries.action, targetId: activityLogEntries.targetId })
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    return found.filter((row) => row.action.startsWith("contact."));
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(consents).where(inArray(consents.accountId, accountIds));
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(lists).where(inArray(lists.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("before it asks", () => {
    it("needs both contacts:write and contacts:delete", async () => {
      for (const scopes of [["contacts:write"], ["contacts:delete"]] as ApiKeyScope[][]) {
        const s = await setup({ scopes });
        const one = await makeContact(s);
        const two = await makeContact(s);
        const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
        expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
        expect(await read(one.id)).toBeDefined();
        expect(await approvals(s.accountId)).toEqual([]);
      }
    });

    it("stops a key that used its daily limit", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      const one = await makeContact(s);
      const two = await makeContact(s);
      await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
    });

    it("answers contact_not_found for a bad ID, an unknown ID and a contact of another account", async () => {
      const s = await setup();
      const other = await setup();
      const mine = await makeContact(s);
      const theirs = await makeContact(other);
      for (const id of ["nope", "ctc_000000000000000000000000", theirs.id]) {
        expect(await mergeContactsAs(db, s.key, { contactId: id, intoId: mine.id })).toMatchObject({
          ok: false,
          error: { code: "contact_not_found", field: "id" },
        });
        expect(await mergeContactsAs(db, s.key, { contactId: mine.id, intoId: id })).toMatchObject({
          ok: false,
          error: { code: "contact_not_found", field: "into" },
        });
      }
      expect(await read(theirs.id)).toBeDefined();
      expect(await approvals(s.accountId)).toEqual([]);
    });

    it("refuses a contact merged into itself, and asks nothing", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: one.id });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_merge", field: "into" } });
      expect(await approvals(s.accountId)).toEqual([]);
    });

    it("keeps a contact that has an email, and does not ask about it", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      await db.insert(messages).values({
        accountId: s.accountId,
        domainId: s.domainId,
        contactId: one.id,
        stream: "transactional",
        fromAddress: `hello@cm-${run}.example.com`,
        subject: "Example subject",
      });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "contact_has_history", field: "id" },
      });
      expect(await read(one.id)).toBeDefined();
      expect(await approvals(s.accountId)).toEqual([]);
    });

    it("keeps a contact that has a stored opt-in, so an opt-in never moves to another address", async () => {
      const s = await setup();
      const one = await makeContact(s, { subscriptionStatus: "subscribed" });
      const two = await makeContact(s);
      await db
        .insert(consents)
        .values({ accountId: s.accountId, contactId: one.id, source: "api" });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_has_history" } });
      expect((await read(two.id))?.subscriptionStatus).toBe("never_subscribed");
      expect(await db.select().from(consents).where(eq(consents.contactId, two.id))).toEqual([]);
    });

    it("allows the contact that stays to have history", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s, { subscriptionStatus: "subscribed" });
      await db
        .insert(consents)
        .values({ accountId: s.accountId, contactId: two.id, source: "api" });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
    });

    it("refuses a merge that would have too many fields, and asks nothing", async () => {
      const s = await setup();
      const fields = (tag: string) =>
        Object.fromEntries(
          Array.from({ length: MAX_ATTRIBUTES - 1 }, (_, i) => [`${tag}${i}`, "x"]),
        );
      const one = await makeContact(s, { attributes: fields("a") });
      const two = await makeContact(s, { attributes: fields("b") });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_attributes", field: "into" },
      });
      expect(await approvals(s.accountId)).toEqual([]);
    });

    it("allows two contacts with the same field name, which counts once", async () => {
      const s = await setup();
      const fields = Object.fromEntries(
        Array.from({ length: MAX_ATTRIBUTES }, (_, i) => [`f${i}`, "x"]),
      );
      const one = await makeContact(s, { attributes: fields });
      const two = await makeContact(s, { attributes: fields });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
    });
  });

  describe("asking", () => {
    it("asks a person first, and changes nothing", async () => {
      const s = await setup();
      const one = await makeContact(s, { firstName: "Sam" });
      const two = await makeContact(s);
      const list = await makeList(s, "News");
      await putOn(s, list.id, one.id);
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({
        ok: true,
        outcome: "approval_pending",
        contactId: one.id,
        intoId: two.id,
      });
      expect(await read(one.id)).toBeDefined();
      expect((await read(two.id))?.firstName).toBeNull();
      expect(await listsOf(one.id)).toEqual([list.id]);
      expect(await listsOf(two.id)).toEqual([]);
      const [request] = await approvals(s.accountId);
      expect(request).toMatchObject({
        kind: "merge_data",
        subjectType: "contact",
        subjectId: `${one.id}.${two.id}`,
        status: "pending",
      });
      expect(request?.summary).toContain(one.id);
      expect(request?.summary).toContain(two.id);
      expect(request?.summary).not.toContain("@");
      expect(await actions(s.accountId)).toEqual([]);
    });

    it("gives the same request when it is asked again", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      const first = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      const again = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(again).toEqual(first);
      expect(await approvals(s.accountId)).toHaveLength(1);
    });

    it("refuses a key in the mode blocked without saving a request", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      const one = await makeContact(s);
      const two = await makeContact(s);
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: false, error: { code: "approval_required" } });
      expect(await approvals(s.accountId)).toEqual([]);
    });
  });

  describe("merging", () => {
    it("merges after a person approved, uses the approval once, and logs both contacts", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      const approvalId = await approved(s, one.id, two.id);
      const done = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(done).toEqual({
        ok: true,
        outcome: "merged",
        contactId: one.id,
        intoId: two.id,
        listsMoved: 0,
        detailsFilled: false,
      });
      expect(await read(one.id)).toBeUndefined();
      expect(await read(two.id)).toBeDefined();
      const [used] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(used?.usedAt).not.toBeNull();
      const log = await actions(s.accountId);
      expect(log).toContainEqual({ action: "contact.merged", targetId: two.id });
      expect(log).toContainEqual({ action: "contact.merged_away", targetId: one.id });
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.accountId, s.accountId),
            eq(activityLogEntries.action, "contact.merged"),
          ),
        );
      expect(entries[0]).toMatchObject({ actorType: "key", actorId: s.key.keyId });
      expect(JSON.stringify(entries)).not.toContain("@");
      // The same call now says the contact is gone, and asks nothing.
      const again = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(again).toMatchObject({ ok: false, error: { code: "contact_not_found" } });
      expect(await approvals(s.accountId)).toHaveLength(1);
    });

    it("moves the lists, and does not double a list that both are on", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      const a = await makeList(s, "A");
      const b = await makeList(s, "B");
      const c = await makeList(s, "C");
      await putOn(s, a.id, one.id);
      await putOn(s, b.id, one.id);
      await putOn(s, b.id, two.id);
      await putOn(s, c.id, two.id);
      await approved(s, one.id, two.id);
      const done = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(done).toMatchObject({ ok: true, outcome: "merged", listsMoved: 1 });
      expect(await listsOf(two.id)).toEqual([a.id, b.id, c.id].sort());
      expect(await listsOf(one.id)).toEqual([]);
    });

    it("fills the name and fields where the kept contact has none, and the kept contact wins", async () => {
      const s = await setup();
      const one = await makeContact(s, {
        firstName: "Gone",
        lastName: "Name",
        attributes: { plan: "pro", city: "Pune" },
      });
      const two = await makeContact(s, { firstName: "Kept", attributes: { plan: "free" } });
      await approved(s, one.id, two.id);
      const done = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(done).toMatchObject({ ok: true, outcome: "merged", detailsFilled: true });
      expect(await read(two.id)).toMatchObject({
        firstName: "Kept",
        lastName: "Name",
        attributes: { plan: "free", city: "Pune" },
      });
    });

    it("says detailsFilled is false when the kept contact already has everything", async () => {
      const s = await setup();
      const one = await makeContact(s, { firstName: "A", attributes: { plan: "pro" } });
      const two = await makeContact(s, {
        firstName: "B",
        lastName: "C",
        attributes: { plan: "free", city: "Pune" },
      });
      await approved(s, one.id, two.id);
      const done = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(done).toMatchObject({ ok: true, outcome: "merged", detailsFilled: false });
      expect(await read(two.id)).toMatchObject({
        firstName: "B",
        lastName: "C",
        attributes: { plan: "free", city: "Pune" },
      });
    });

    it("never changes the subscription status of the kept contact", async () => {
      const s = await setup();
      for (const status of ["never_subscribed", "subscribed", "unsubscribed"] as const) {
        const one = await makeContact(s, { subscriptionStatus: "unsubscribed" });
        const two = await makeContact(s, { subscriptionStatus: status });
        await approved(s, one.id, two.id);
        await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
        expect((await read(two.id))?.subscriptionStatus).toBe(status);
      }
    });

    it("does not touch a suppression of the address that went", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      await db
        .insert(suppressions)
        .values({ accountId: s.accountId, email: one.email, reason: "manual", scope: "all" });
      await approved(s, one.id, two.id);
      await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      const kept = await db
        .select()
        .from(suppressions)
        .where(eq(suppressions.accountId, s.accountId));
      expect(kept.map((row) => row.email)).toEqual([one.email]);
    });

    it("does not merge with an approval for another pair", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      const three = await makeContact(s);
      await approved(s, one.id, two.id);
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: three.id });
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending", intoId: three.id });
      expect(await read(one.id)).toBeDefined();
      // The other direction is another pair too.
      const back = await mergeContactsAs(db, s.key, { contactId: two.id, intoId: one.id });
      expect(back).toMatchObject({ ok: true, outcome: "approval_pending" });
      expect(await read(two.id)).toBeDefined();
    });

    it("does not merge a delete approval into a merge", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      await db.insert(approvalRequests).values({
        accountId: s.accountId,
        kind: "delete_data",
        subjectType: "contact",
        subjectId: one.id,
        summary: "Delete a contact.",
        status: "approved",
        requestedByType: "agent",
        requestedById: s.key.keyId,
      });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
      expect(await read(one.id)).toBeDefined();
    });

    it("keeps both contacts and the approval when history appears after the yes", async () => {
      const s = await setup();
      const one = await makeContact(s, { firstName: "Gone" });
      const two = await makeContact(s);
      const approvalId = await approved(s, one.id, two.id);
      await db
        .insert(consents)
        .values({ accountId: s.accountId, contactId: one.id, source: "api" });
      const result = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_has_history" } });
      expect(await read(one.id)).toBeDefined();
      expect((await read(two.id))?.firstName).toBeNull();
      const [kept] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(kept).toMatchObject({ status: "approved", usedAt: null });
    });

    it("keeps everything and gives the approval back when an opt-in lands just before the merge", async () => {
      const s = await setup();
      const one = await makeContact(s, { firstName: "Gone" });
      const two = await makeContact(s);
      const list = await makeList(s, "Racing");
      await putOn(s, list.id, one.id);
      const approvalId = await approved(s, one.id, two.id);
      const racing = wrap(db, {
        transaction: async (body: Parameters<Db["transaction"]>[0]) => {
          await db
            .insert(consents)
            .values({ accountId: s.accountId, contactId: one.id, source: "api" });
          return db.transaction(body);
        },
      });
      const result = await mergeContactsAs(racing, s.key, { contactId: one.id, intoId: two.id });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_has_history" } });
      expect(await read(one.id)).toBeDefined();
      expect((await read(two.id))?.firstName).toBeNull();
      expect(await listsOf(two.id)).toEqual([]);
      const [kept] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(kept).toMatchObject({ status: "approved", usedAt: null });
    });

    it("changes nothing at all when a step fails inside the transaction", async () => {
      const s = await setup();
      const one = await makeContact(s, { firstName: "Gone" });
      const two = await makeContact(s);
      const list = await makeList(s, "Failing");
      await putOn(s, list.id, one.id);
      const approvalId = await approved(s, one.id, two.id);
      const failing = wrap(db, {
        transaction: (body: (tx: Db) => Promise<unknown>) =>
          db.transaction((tx) =>
            body(
              wrap(tx, {
                insert: (table: unknown) => {
                  if (table === activityLogEntries) throw new Error("Example failure.");
                  return tx.insert(table as typeof contacts);
                },
              }) as unknown as Db,
            ),
          ),
      });
      await expect(
        mergeContactsAs(failing, s.key, { contactId: one.id, intoId: two.id }),
      ).rejects.toThrow("Example failure.");
      expect(await read(one.id)).toBeDefined();
      expect((await read(two.id))?.firstName).toBeNull();
      expect(await listsOf(two.id)).toEqual([]);
      expect(await listsOf(one.id)).toEqual([list.id]);
      const [kept] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(kept).toMatchObject({ status: "approved", usedAt: null });
    });

    it("asks nothing when the other call merged them at the same moment", async () => {
      const s = await setup();
      const one = await makeContact(s);
      const two = await makeContact(s);
      await approved(s, one.id, two.id);
      const first = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(first).toMatchObject({ ok: true, outcome: "merged" });
      const second = await mergeContactsAs(db, s.key, { contactId: one.id, intoId: two.id });
      expect(second).toMatchObject({ ok: false, error: { code: "contact_not_found" } });
      expect(await approvals(s.accountId)).toHaveLength(1);
    });
  });
});
