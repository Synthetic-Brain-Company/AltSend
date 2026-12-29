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
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import {
  deleteContactAs,
  IMPORT_APPROVAL_THRESHOLD,
  importContactsAs,
  MAX_IMPORT_CONTACTS,
} from "./contact-changes.js";
import type { PersonCaller } from "./person-caller.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["contacts:write", "contacts:subscribe", "contacts:delete"];

describe("contact import and delete", () => {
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
      .values({ name: `Example Contact Changes ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `cc${counter}-${run}.example.com`,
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

  const addresses = (n: number, tag: string) =>
    Array.from({ length: n }, (_, i) => `${tag}${i}-${run}@example.org`);
  const rows = (list: string[]) => list.map((email) => ({ email }));

  async function approve(s: Setup, approvalId: string) {
    const result = await decideApprovalAs(db, person(s.accountId), {
      approvalId,
      decision: "approve",
    });
    if (!result.ok) throw new Error("Setup failed.");
  }

  // The same database, but a statement that matches fails or a step runs first. It lets a test
  // make something happen "at the same moment" without a race.
  const wrap = <T extends object>(target: T, replace: Record<string, unknown>): T =>
    new Proxy(target, {
      get(t, prop) {
        if (typeof prop === "string" && prop in replace) return replace[prop];
        const value = Reflect.get(t, prop);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });
  const failingConsents = (real: Db): Db =>
    wrap(real, {
      transaction: (run: (tx: Db) => Promise<unknown>) =>
        real.transaction((tx) =>
          run(
            wrap(tx, {
              insert: (table: unknown) => {
                if (table === consents) throw new Error("Example failure.");
                return tx.insert(table as typeof contacts);
              },
            }) as unknown as Db,
          ),
        ),
    });

  const countContacts = async (accountId: string) =>
    (await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.accountId, accountId)))
      .length;

  async function actions(accountId: string, prefix: string) {
    const found = await db
      .select({ action: activityLogEntries.action })
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    return found.map((row) => row.action).filter((action) => action.startsWith(prefix));
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(consents).where(inArray(consents.accountId, accountIds));
      await db.delete(messages).where(inArray(messages.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("importContactsAs", () => {
    it("needs the contacts:write scope, and says so before it reads the list", async () => {
      const s = await setup({ scopes: ["contacts:subscribe"] });
      const result = await importContactsAs(db, s.key, { contacts: [{ email: "not an address" }] });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(await countContacts(s.accountId)).toBe(0);
    });

    it("needs the contacts:subscribe scope to subscribe", async () => {
      const s = await setup({ scopes: ["contacts:write"] });
      const result = await importContactsAs(db, s.key, {
        contacts: rows(addresses(1, "a")),
        subscribe: true,
        consentNote: "Ticked the box.",
      });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(await countContacts(s.accountId)).toBe(0);
    });

    it("stops a key that used its daily limit", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      const first = await importContactsAs(db, s.key, { contacts: rows(addresses(2, "l")) });
      expect(first).toMatchObject({ ok: true, outcome: "imported" });
      const second = await importContactsAs(db, s.key, { contacts: rows(addresses(2, "m")) });
      expect(second).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
      expect(await countContacts(s.accountId)).toBe(2);
    });

    it("refuses an empty list and a list that is too long", async () => {
      const s = await setup();
      for (const list of [[], rows(addresses(MAX_IMPORT_CONTACTS + 1, "z"))]) {
        const result = await importContactsAs(db, s.key, { contacts: list });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_import", field: "contacts" },
        });
      }
      expect(await countContacts(s.accountId)).toBe(0);
    });

    it("refuses the whole import when one address is not valid, and names its place", async () => {
      const s = await setup();
      const list = [...addresses(2, "g"), "not an address", ...addresses(1, "h")];
      const result = await importContactsAs(db, s.key, { contacts: rows(list) });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_email", field: "contacts.2.email" },
      });
      expect(await countContacts(s.accountId)).toBe(0);
    });

    it("checks the note: needed with subscribe, refused without it, 500 characters at most", async () => {
      const s = await setup();
      const list = rows(addresses(1, "n"));
      for (const input of [
        { contacts: list, subscribe: true },
        { contacts: list, subscribe: true, consentNote: "   " },
        { contacts: list, subscribe: true, consentNote: "x".repeat(501) },
        { contacts: list, consentNote: "Ticked the box." },
        { contacts: list, subscribe: false, consentNote: "Ticked the box." },
      ]) {
        const result = await importContactsAs(db, s.key, input);
        expect(result).toMatchObject({
          ok: false,
          error: { code: "invalid_note", field: "consentNote" },
        });
      }
      expect(await countContacts(s.accountId)).toBe(0);
    });

    it("imports a small list at once as never subscribed, and counts each address once", async () => {
      const s = await setup();
      const [a, b] = addresses(2, "s");
      if (a === undefined || b === undefined) throw new Error("Setup failed.");
      const result = await importContactsAs(db, s.key, {
        contacts: rows([a, ` ${a.toUpperCase()} `, b]),
      });
      expect(result).toEqual({
        ok: true,
        outcome: "imported",
        total: 2,
        created: 2,
        existing: 0,
        subscribed: 0,
        skippedSuppressed: 0,
        addedToList: 0,
      });
      const saved = await db.select().from(contacts).where(eq(contacts.accountId, s.accountId));
      expect(saved.map((row) => row.email).sort()).toEqual([a, b].sort());
      expect(saved.every((row) => row.subscriptionStatus === "never_subscribed")).toBe(true);
      expect(await db.select().from(consents).where(eq(consents.accountId, s.accountId))).toEqual(
        [],
      );
    });

    it("is safe to repeat: the second call creates nothing", async () => {
      const s = await setup();
      const list = rows(addresses(3, "r"));
      await importContactsAs(db, s.key, { contacts: list });
      const again = await importContactsAs(db, s.key, { contacts: list });
      expect(again).toMatchObject({ ok: true, created: 0, existing: 3, total: 3 });
      expect(await countContacts(s.accountId)).toBe(3);
    });

    it("writes one log entry for the whole import, with no address in it", async () => {
      const s = await setup();
      await importContactsAs(db, s.key, { contacts: rows(addresses(3, "w")) });
      const found = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.accountId, s.accountId),
            eq(activityLogEntries.action, "contact.imported"),
          ),
        );
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ actorType: "key", targetType: "contact_import" });
      expect(JSON.stringify(found[0])).not.toContain("@");
    });

    it("subscribes with one consent row each, from the source import, with the note", async () => {
      const s = await setup();
      const list = addresses(3, "c");
      const result = await importContactsAs(db, s.key, {
        contacts: rows(list),
        subscribe: true,
        consentNote: " Ticked the box on the sign-up page. ",
      });
      expect(result).toMatchObject({ ok: true, created: 3, subscribed: 3, skippedSuppressed: 0 });
      const saved = await db.select().from(contacts).where(eq(contacts.accountId, s.accountId));
      expect(saved.every((row) => row.subscriptionStatus === "subscribed")).toBe(true);
      const proofs = await db.select().from(consents).where(eq(consents.accountId, s.accountId));
      expect(proofs).toHaveLength(3);
      expect(proofs.every((row) => row.source === "import")).toBe(true);
      expect(proofs.every((row) => row.note === "Ticked the box on the sign-up page.")).toBe(true);
      expect(new Set(proofs.map((row) => row.contactId)).size).toBe(3);
    });

    it("subscribes a contact that exists, once: a second import adds no second consent row", async () => {
      const s = await setup();
      const list = addresses(2, "e");
      await importContactsAs(db, s.key, { contacts: rows(list) });
      const subscribe = { contacts: rows(list), subscribe: true, consentNote: "Ticked the box." };
      const first = await importContactsAs(db, s.key, subscribe);
      expect(first).toMatchObject({ ok: true, created: 0, existing: 2, subscribed: 2 });
      const second = await importContactsAs(db, s.key, subscribe);
      expect(second).toMatchObject({ ok: true, created: 0, existing: 2, subscribed: 0 });
      expect(
        await db.select().from(consents).where(eq(consents.accountId, s.accountId)),
      ).toHaveLength(2);
    });

    it("skips a suppressed address when it subscribes, and does not add it", async () => {
      const s = await setup();
      const [a, b] = addresses(2, "x");
      if (a === undefined || b === undefined) throw new Error("Setup failed.");
      await db
        .insert(suppressions)
        .values({ accountId: s.accountId, email: a, reason: "bounce", scope: "all" });
      const result = await importContactsAs(db, s.key, {
        contacts: rows([a, b]),
        subscribe: true,
        consentNote: "Ticked the box.",
      });
      expect(result).toMatchObject({
        ok: true,
        total: 2,
        created: 1,
        subscribed: 1,
        skippedSuppressed: 1,
      });
      const saved = await db.select().from(contacts).where(eq(contacts.accountId, s.accountId));
      expect(saved.map((row) => row.email)).toEqual([b]);
    });

    it("adds a suppressed address as never subscribed when it does not subscribe", async () => {
      const s = await setup();
      const [a] = addresses(1, "y");
      if (a === undefined) throw new Error("Setup failed.");
      await db
        .insert(suppressions)
        .values({ accountId: s.accountId, email: a, reason: "complaint", scope: "all" });
      const result = await importContactsAs(db, s.key, { contacts: rows([a]) });
      expect(result).toMatchObject({ ok: true, created: 1, subscribed: 0, skippedSuppressed: 0 });
      const saved = await db.select().from(contacts).where(eq(contacts.accountId, s.accountId));
      expect(saved[0]?.subscriptionStatus).toBe("never_subscribed");
    });

    it("never touches the contacts of another account", async () => {
      const s = await setup();
      const other = await setup();
      const list = addresses(2, "t");
      await importContactsAs(db, other.key, { contacts: rows(list) });
      const result = await importContactsAs(db, s.key, {
        contacts: rows(list),
        subscribe: true,
        consentNote: "Ticked the box.",
      });
      expect(result).toMatchObject({ ok: true, created: 2, subscribed: 2 });
      const theirs = await db
        .select()
        .from(contacts)
        .where(eq(contacts.accountId, other.accountId));
      expect(theirs.every((row) => row.subscriptionStatus === "never_subscribed")).toBe(true);
      expect(
        await db.select().from(consents).where(eq(consents.accountId, other.accountId)),
      ).toEqual([]);
    });

    it("accepts exactly the largest list, and asks a person for it", async () => {
      const s = await setup();
      const result = await importContactsAs(db, s.key, {
        contacts: rows(addresses(MAX_IMPORT_CONTACTS, "mx")),
      });
      expect(result).toMatchObject({
        ok: true,
        outcome: "approval_pending",
        total: MAX_IMPORT_CONTACTS,
      });
    });

    it("looks for suppressions of this account only", async () => {
      const s = await setup();
      const other = await setup();
      const [a] = addresses(1, "sp");
      if (a === undefined) throw new Error("Setup failed.");
      await db
        .insert(suppressions)
        .values({ accountId: other.accountId, email: a, reason: "bounce", scope: "all" });
      const result = await importContactsAs(db, s.key, {
        contacts: rows([a]),
        subscribe: true,
        consentNote: "Ticked the box.",
      });
      expect(result).toMatchObject({ ok: true, created: 1, subscribed: 1, skippedSuppressed: 0 });
    });

    it("saves nothing when a step fails in the middle of a small import", async () => {
      const s = await setup();
      await expect(
        importContactsAs(failingConsents(db), s.key, {
          contacts: rows(addresses(3, "ft")),
          subscribe: true,
          consentNote: "Ticked the box.",
        }),
      ).rejects.toThrow("Example failure.");
      expect(await countContacts(s.accountId)).toBe(0);
      expect(await actions(s.accountId, "contact.")).toEqual([]);
    });

    describe("a big import", () => {
      const big = (tag: string, n = IMPORT_APPROVAL_THRESHOLD + 1) => rows(addresses(n, tag));

      it("runs at once at the threshold", async () => {
        const s = await setup();
        const result = await importContactsAs(db, s.key, {
          contacts: big("th", IMPORT_APPROVAL_THRESHOLD),
        });
        expect(result).toMatchObject({
          ok: true,
          outcome: "imported",
          created: IMPORT_APPROVAL_THRESHOLD,
        });
        expect(await countContacts(s.accountId)).toBe(IMPORT_APPROVAL_THRESHOLD);
        expect(
          await db
            .select()
            .from(approvalRequests)
            .where(eq(approvalRequests.accountId, s.accountId)),
        ).toEqual([]);
      });

      it("asks a person above the threshold, and imports nothing", async () => {
        const s = await setup();
        const result = await importContactsAs(db, s.key, { contacts: big("ab") });
        expect(result).toMatchObject({
          ok: true,
          outcome: "approval_pending",
          total: IMPORT_APPROVAL_THRESHOLD + 1,
        });
        expect(await countContacts(s.accountId)).toBe(0);
        const requests = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.accountId, s.accountId));
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          kind: "contact_import",
          subjectType: "contact_import",
          status: "pending",
          requestedByType: "key",
        });
        expect(requests[0]?.subjectId).toMatch(/^[0-9a-f]{32}$/);
        expect(requests[0]?.summary).toContain("1001 contacts");
        expect(requests[0]?.summary).toContain("not marked as opted in");
        expect(JSON.stringify(requests[0])).not.toContain("@");
        expect(await actions(s.accountId, "contact.")).toEqual([]);
      });

      it("gives the same request for the same list, in any order and spelling", async () => {
        const s = await setup();
        const list = big("od");
        const first = await importContactsAs(db, s.key, { contacts: list });
        const again = await importContactsAs(db, s.key, {
          contacts: [...list].reverse().map((row) => ({ email: row.email.toUpperCase() })),
        });
        if (!first.ok || !again.ok) throw new Error("Setup failed.");
        expect(again).toMatchObject({
          outcome: "approval_pending",
          approvalId: first.outcome === "approval_pending" ? first.approvalId : "",
        });
        expect(
          await db
            .select()
            .from(approvalRequests)
            .where(eq(approvalRequests.accountId, s.accountId)),
        ).toHaveLength(1);
      });

      it("needs a new request for a different list, or for different options", async () => {
        const s = await setup();
        const list = big("df");
        await importContactsAs(db, s.key, { contacts: list });
        await importContactsAs(db, s.key, {
          contacts: [...list, { email: `more-${run}@example.org` }],
        });
        await importContactsAs(db, s.key, {
          contacts: list,
          subscribe: true,
          consentNote: "Ticked.",
        });
        await importContactsAs(db, s.key, {
          contacts: list,
          subscribe: true,
          consentNote: "Other.",
        });
        expect(
          await db
            .select()
            .from(approvalRequests)
            .where(eq(approvalRequests.accountId, s.accountId)),
        ).toHaveLength(4);
      });

      it("says in the request when the people are marked as opted in", async () => {
        const s = await setup();
        await importContactsAs(db, s.key, {
          contacts: big("op"),
          subscribe: true,
          consentNote: "Ticked.",
        });
        const [request] = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.accountId, s.accountId));
        expect(request?.summary).toContain("all marked as opted in");
      });

      it("refuses a key in the mode blocked without saving a request", async () => {
        const s = await setup({ controls: { approvalMode: "blocked" } });
        const result = await importContactsAs(db, s.key, { contacts: big("bl") });
        expect(result).toMatchObject({ ok: false, error: { code: "approval_required" } });
        expect(
          await db
            .select()
            .from(approvalRequests)
            .where(eq(approvalRequests.accountId, s.accountId)),
        ).toEqual([]);
      });

      it("checks the list before it asks: a bad address saves no request", async () => {
        const s = await setup();
        const list = [...big("ba"), { email: "not an address" }];
        const result = await importContactsAs(db, s.key, { contacts: list });
        expect(result).toMatchObject({ ok: false, error: { code: "invalid_email" } });
        expect(
          await db
            .select()
            .from(approvalRequests)
            .where(eq(approvalRequests.accountId, s.accountId)),
        ).toEqual([]);
      });

      it("imports after a person approved, in chunks, and uses the approval once", async () => {
        const s = await setup();
        const list = big("ok", 2_500);
        const input = { contacts: list, subscribe: true, consentNote: "Ticked the box." };
        const asked = await importContactsAs(db, s.key, input);
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        await approve(s, asked.approvalId);
        const done = await importContactsAs(db, s.key, input);
        expect(done).toEqual({
          ok: true,
          outcome: "imported",
          total: 2_500,
          created: 2_500,
          existing: 0,
          subscribed: 2_500,
          skippedSuppressed: 0,
          addedToList: 0,
        });
        expect(await countContacts(s.accountId)).toBe(2_500);
        expect(
          await db.select().from(consents).where(eq(consents.accountId, s.accountId)),
        ).toHaveLength(2_500);
        const [used] = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, asked.approvalId));
        expect(used?.status).toBe("approved");
        expect(used?.usedAt).not.toBeNull();
        const logged = await db
          .select()
          .from(activityLogEntries)
          .where(
            and(
              eq(activityLogEntries.accountId, s.accountId),
              eq(activityLogEntries.action, "contact.imported"),
            ),
          );
        expect(logged).toHaveLength(1);
        expect(logged[0]?.targetId).toBe(asked.approvalId);
        // The yes is gone: the same call again asks again.
        const again = await importContactsAs(db, s.key, input);
        expect(again).toMatchObject({ ok: true, outcome: "approval_pending" });
      });

      it("keeps the approval when the import fails, so the call can be repeated", async () => {
        const s = await setup();
        const input = { contacts: big("fa"), subscribe: true, consentNote: "Ticked the box." };
        const asked = await importContactsAs(db, s.key, input);
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        await approve(s, asked.approvalId);
        await expect(importContactsAs(failingConsents(db), s.key, input)).rejects.toThrow(
          "Example failure.",
        );
        expect(await countContacts(s.accountId)).toBe(0);
        const [kept] = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, asked.approvalId));
        expect(kept).toMatchObject({ status: "approved", usedAt: null });
        const retry = await importContactsAs(db, s.key, input);
        expect(retry).toMatchObject({ ok: true, outcome: "imported", created: 1001 });
      });

      it("does not import after a person rejected it", async () => {
        const s = await setup();
        const list = big("rj");
        const asked = await importContactsAs(db, s.key, { contacts: list });
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        await decideApprovalAs(db, person(s.accountId), {
          approvalId: asked.approvalId,
          decision: "reject",
        });
        const again = await importContactsAs(db, s.key, { contacts: list });
        expect(again).toMatchObject({ ok: true, outcome: "approval_pending" });
        expect(await countContacts(s.accountId)).toBe(0);
      });

      it("does not use an approval of another list", async () => {
        const s = await setup();
        const asked = await importContactsAs(db, s.key, { contacts: big("la") });
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        await approve(s, asked.approvalId);
        const other = await importContactsAs(db, s.key, { contacts: big("lb") });
        expect(other).toMatchObject({ ok: true, outcome: "approval_pending" });
        expect(await countContacts(s.accountId)).toBe(0);
      });

      it("does not use an approval of another account", async () => {
        const s = await setup();
        const other = await setup();
        const list = big("ac");
        const asked = await importContactsAs(db, s.key, { contacts: list });
        if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
        await approve(s, asked.approvalId);
        const result = await importContactsAs(db, other.key, { contacts: list });
        expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
        expect(await countContacts(other.accountId)).toBe(0);
      });
    });
  });

  describe("deleteContactAs", () => {
    async function makeContact(s: Setup, tag: string) {
      const [email] = addresses(1, tag);
      if (email === undefined) throw new Error("Setup failed.");
      const [row] = await db.insert(contacts).values({ accountId: s.accountId, email }).returning();
      if (!row) throw new Error("Setup failed.");
      return row;
    }
    const exists = async (id: string) =>
      (await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, id))).length === 1;

    it("needs the contacts:delete scope", async () => {
      const s = await setup({ scopes: ["contacts:write"] });
      const contact = await makeContact(s, "ds");
      const result = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      expect(await exists(contact.id)).toBe(true);
    });

    it("stops a key that used its daily limit", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      await importContactsAs(db, s.key, { contacts: rows(addresses(1, "dl")) });
      const contact = await makeContact(s, "dm");
      const result = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(result).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
    });

    it("answers contact_not_found for a bad ID, an unknown ID and a contact of another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeContact(other, "dn");
      for (const contactId of ["nope", "ctc_000000000000000000000000", theirs.id]) {
        const result = await deleteContactAs(db, s.key, { contactId });
        expect(result).toMatchObject({
          ok: false,
          error: { code: "contact_not_found", field: "id" },
        });
      }
      expect(await exists(theirs.id)).toBe(true);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("asks a person first, and deletes nothing", async () => {
      const s = await setup();
      const contact = await makeContact(s, "da");
      const result = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(result).toMatchObject({
        ok: true,
        outcome: "approval_pending",
        contactId: contact.id,
      });
      expect(await exists(contact.id)).toBe(true);
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(request).toMatchObject({
        kind: "delete_data",
        subjectType: "contact",
        subjectId: contact.id,
        status: "pending",
      });
      expect(request?.summary).toContain(contact.id);
      expect(request?.summary).not.toContain("@");
      expect(await actions(s.accountId, "contact.deleted")).toEqual([]);
    });

    it("gives the same request when it is asked again", async () => {
      const s = await setup();
      const contact = await makeContact(s, "dr");
      const first = await deleteContactAs(db, s.key, { contactId: contact.id });
      const again = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(first).toMatchObject({ ok: true, outcome: "approval_pending" });
      expect(again).toEqual(first);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toHaveLength(1);
    });

    it("refuses a key in the mode blocked without saving a request", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      const contact = await makeContact(s, "db");
      const result = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(result).toMatchObject({ ok: false, error: { code: "approval_required" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("deletes after a person approved, logs it, and uses the approval once", async () => {
      const s = await setup();
      const contact = await makeContact(s, "dd");
      const asked = await deleteContactAs(db, s.key, { contactId: contact.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const done = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(done).toEqual({ ok: true, outcome: "deleted", contactId: contact.id });
      expect(await exists(contact.id)).toBe(false);
      expect(await actions(s.accountId, "contact.deleted")).toEqual(["contact.deleted"]);
      const [entry] = await db
        .select()
        .from(activityLogEntries)
        .where(
          and(
            eq(activityLogEntries.accountId, s.accountId),
            eq(activityLogEntries.action, "contact.deleted"),
          ),
        );
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "contact",
        targetId: contact.id,
      });
      expect(JSON.stringify(entry)).not.toContain("@");
      const [used] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(used?.usedAt).not.toBeNull();
      // The contact is gone, so the same call now says so, and asks nothing.
      const again = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(again).toMatchObject({ ok: false, error: { code: "contact_not_found" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toHaveLength(1);
    });

    it("does not delete a contact with an approval for another contact", async () => {
      const s = await setup();
      const one = await makeContact(s, "d1");
      const two = await makeContact(s, "d2");
      const asked = await deleteContactAs(db, s.key, { contactId: one.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const result = await deleteContactAs(db, s.key, { contactId: two.id });
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending", contactId: two.id });
      expect(await exists(two.id)).toBe(true);
      expect(await exists(one.id)).toBe(true);
    });

    it("keeps a contact that has an email, and does not ask about it", async () => {
      const s = await setup();
      const contact = await makeContact(s, "dh");
      await db.insert(messages).values({
        accountId: s.accountId,
        domainId: s.domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: `hello@cc-${run}.example.com`,
        subject: "Example subject",
      });
      const result = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "contact_has_history", field: "id" },
      });
      expect(await exists(contact.id)).toBe(true);
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("keeps a contact that has a stored opt-in", async () => {
      const s = await setup();
      await importContactsAs(db, s.key, {
        contacts: rows(addresses(1, "di")),
        subscribe: true,
        consentNote: "Ticked the box.",
      });
      const [contact] = await db.select().from(contacts).where(eq(contacts.accountId, s.accountId));
      if (!contact) throw new Error("Setup failed.");
      const result = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_has_history" } });
      expect(await exists(contact.id)).toBe(true);
    });

    it("keeps the contact and the approval when history appears after the yes", async () => {
      const s = await setup();
      const contact = await makeContact(s, "dj");
      const asked = await deleteContactAs(db, s.key, { contactId: contact.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      await db
        .insert(consents)
        .values({ accountId: s.accountId, contactId: contact.id, source: "api" });
      const result = await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_has_history" } });
      expect(await exists(contact.id)).toBe(true);
    });

    it("keeps the contact and the approval when an opt-in appears just before the delete", async () => {
      const s = await setup();
      const contact = await makeContact(s, "dq");
      const asked = await deleteContactAs(db, s.key, { contactId: contact.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      // The opt-in lands after the first look and before the transaction.
      const racing = wrap(db, {
        transaction: async (run: Parameters<Db["transaction"]>[0]) => {
          await db
            .insert(consents)
            .values({ accountId: s.accountId, contactId: contact.id, source: "api" });
          return db.transaction(run);
        },
      });
      const result = await deleteContactAs(racing, s.key, { contactId: contact.id });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_has_history" } });
      expect(await exists(contact.id)).toBe(true);
      const [kept] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(kept).toMatchObject({ status: "approved", usedAt: null });
    });

    it("asks nothing when the contact is deleted at the same moment", async () => {
      const s = await setup();
      const contact = await makeContact(s, "dz");
      const racing = wrap(db, {
        transaction: async (run: Parameters<Db["transaction"]>[0]) => {
          const outcome = await db.transaction(run);
          await db.delete(contacts).where(eq(contacts.id, contact.id));
          return outcome;
        },
      });
      const result = await deleteContactAs(racing, s.key, { contactId: contact.id });
      expect(result).toMatchObject({ ok: false, error: { code: "contact_not_found" } });
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("keeps the suppression of the address: a deleted contact is still never emailed", async () => {
      const s = await setup();
      const contact = await makeContact(s, "dk");
      await db
        .insert(suppressions)
        .values({ accountId: s.accountId, email: contact.email, reason: "bounce", scope: "all" });
      const asked = await deleteContactAs(db, s.key, { contactId: contact.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      await deleteContactAs(db, s.key, { contactId: contact.id });
      expect(await exists(contact.id)).toBe(false);
      expect(
        await db.select().from(suppressions).where(eq(suppressions.accountId, s.accountId)),
      ).toHaveLength(1);
    });
  });
});
