import {
  accounts,
  activityLogEntries,
  apiKeys,
  contacts,
  createDb,
  eq,
  inArray,
  listMembers,
  lists,
  segments,
  suppressions,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { listContactsAs } from "./read-contacts.js";
import {
  countSegmentAs,
  createSegmentAs,
  getSegmentAs,
  listSegmentsAs,
  MAX_SEGMENT_NAME_LENGTH,
  updateSegmentAs,
} from "./segments.js";

// Segments (D-126): saved, read, changed and counted. Needs a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["segments:read", "segments:write", "contacts:read"];

const PRO = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }] };

describe("segments", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const run = Math.random().toString(36).slice(2, 10);
  let counter = 0;
  let people = 0;

  async function setup(scopes: ApiKeyScope[] = ALL, controls: Record<string, unknown> = {}) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Segments ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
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
    return { accountId: account.id, key: auth.caller as KeyCaller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function person(
    s: Setup,
    extra: Partial<typeof contacts.$inferInsert> = {},
  ): Promise<{ id: string; email: string }> {
    const [row] = await db
      .insert(contacts)
      .values({
        accountId: s.accountId,
        email: `p${++people}-${run}@example.org`,
        subscriptionStatus: "subscribed",
        ...extra,
      })
      .returning({ id: contacts.id, email: contacts.email });
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function makeList(s: Setup, name = "Example list") {
    const [row] = await db.insert(lists).values({ accountId: s.accountId, name }).returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }

  async function make(s: Setup, rule: unknown = PRO, name = "Pro users") {
    const result = await createSegmentAs(db, s.key, { name, rule });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return result.segment;
  }

  const logOf = async (accountId: string) =>
    (await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId)))
      .filter((entry) => entry.action.startsWith("segment."))
      .map((entry) => entry.action);

  // The people that match a rule, as a count of all and a count a broadcast would reach.
  async function counts(s: Setup, rule: unknown) {
    const segment = await make(s, rule);
    const result = await countSegmentAs(db, s.key, { segmentId: segment.id });
    if (!result.ok) throw new Error(`Count failed: ${result.error.code}`);
    return { matching: result.count.matching, reachable: result.count.reachable };
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(listMembers).where(inArray(listMembers.accountId, accountIds));
      await db.delete(lists).where(inArray(lists.accountId, accountIds));
      await db.delete(segments).where(inArray(segments.accountId, accountIds));
      await db.delete(suppressions).where(inArray(suppressions.accountId, accountIds));
      await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("createSegmentAs", () => {
    it("saves a segment, trims the name, and logs it by ID only", async () => {
      const s = await setup();
      const result = await createSegmentAs(db, s.key, { name: "  Pro users  ", rule: PRO });
      if (!result.ok) throw new Error("This should work.");
      expect(result.created).toBe(true);
      expect(result.segment).toMatchObject({ name: "Pro users", rule: PRO });
      expect(result.segment.id).toMatch(/^seg_[0-9A-Za-z]{24}$/);
      expect(await logOf(s.accountId)).toEqual(["segment.created"]);
      const entries = await db
        .select()
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, s.accountId));
      const entry = entries.find((one) => one.action === "segment.created");
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "segment",
        targetId: result.segment.id,
      });
      // No word of the name or of the rule is in the log.
      expect(JSON.stringify(entry)).not.toContain("Pro users");
      expect(JSON.stringify(entry)).not.toContain("plan");
    });

    it("keeps the rule clean: times are in one form, and nothing extra is saved", async () => {
      const s = await setup();
      const segment = await make(s, {
        conditions: [{ type: "added", since: "2026-12-01T02:00:00+02:00" }],
      });
      expect(segment.rule).toEqual({
        conditions: [{ type: "added", since: "2026-12-01T00:00:00.000Z" }],
      });
    });

    it("needs the segments:write scope", async () => {
      const s = await setup(["segments:read"]);
      expect(await createSegmentAs(db, s.key, { name: "Pro", rule: PRO })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      expect(await db.select().from(segments).where(eq(segments.accountId, s.accountId))).toEqual(
        [],
      );
    });

    it.each([
      ["an empty name", "   "],
      ["a name that is too long", "x".repeat(MAX_SEGMENT_NAME_LENGTH + 1)],
      ["a name with a line break", "a\nb"],
      ["a name with a right-to-left override", "a\u202Eb"],
    ])("refuses %s and saves nothing", async (_label, name) => {
      const s = await setup();
      expect(await createSegmentAs(db, s.key, { name, rule: PRO })).toMatchObject({
        ok: false,
        error: { code: "invalid_segment", field: "name" },
      });
      expect(await db.select().from(segments).where(eq(segments.accountId, s.accountId))).toEqual(
        [],
      );
      expect(await logOf(s.accountId)).toEqual([]);
    });

    it("refuses a rule that is not valid, and names the field", async () => {
      const s = await setup();
      expect(
        await createSegmentAs(db, s.key, {
          name: "Bad",
          rule: { conditions: [{ type: "attribute", name: "Plan", op: "exists" }] },
        }),
      ).toMatchObject({
        ok: false,
        error: { code: "invalid_segment", field: "rule.conditions[0].name" },
      });
    });

    it("refuses a list that is not in the account, including a list of another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      const missing = `lst_${"z".repeat(24)}`;
      for (const listId of [theirs.id, missing]) {
        expect(
          await createSegmentAs(db, s.key, {
            name: "Bad",
            rule: { conditions: [PRO.conditions[0], { type: "list", listId }] },
          }),
        ).toMatchObject({
          ok: false,
          error: { code: "list_not_found", field: "rule.conditions[1].listId" },
        });
      }
      expect(await db.select().from(segments).where(eq(segments.accountId, s.accountId))).toEqual(
        [],
      );
    });

    it("accepts a list of the account", async () => {
      const s = await setup();
      const list = await makeList(s);
      const segment = await make(s, { conditions: [{ type: "list", listId: list.id }] });
      expect(segment.rule).toEqual({ conditions: [{ type: "list", listId: list.id }] });
    });

    it("gives the first segment for a repeated Idempotency-Key, and writes once", async () => {
      const s = await setup();
      const first = await createSegmentAs(db, s.key, {
        name: "One",
        rule: PRO,
        idempotencyKey: "key-1",
      });
      const second = await createSegmentAs(db, s.key, {
        name: "Two",
        rule: PRO,
        idempotencyKey: "key-1",
      });
      if (!first.ok || !second.ok) throw new Error("This should work.");
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.segment.id).toBe(first.segment.id);
      expect(second.segment.name).toBe("One");
      expect(await logOf(s.accountId)).toEqual(["segment.created"]);
    });

    it("gives the first segment when two calls with one key run at the same time", async () => {
      const s = await setup();
      const results = await Promise.all(
        [1, 2, 3].map(() =>
          createSegmentAs(db, s.key, { name: "Race", rule: PRO, idempotencyKey: "race" }),
        ),
      );
      const ids = new Set(results.map((r) => (r.ok ? r.segment.id : "failed")));
      expect(ids.size).toBe(1);
      expect(ids.has("failed")).toBe(false);
      expect(
        await db.select().from(segments).where(eq(segments.accountId, s.accountId)),
      ).toHaveLength(1);
    });

    it("does not share an Idempotency-Key between accounts", async () => {
      const a = await setup();
      const b = await setup();
      const one = await createSegmentAs(db, a.key, {
        name: "A",
        rule: PRO,
        idempotencyKey: "same",
      });
      const two = await createSegmentAs(db, b.key, {
        name: "B",
        rule: PRO,
        idempotencyKey: "same",
      });
      if (!one.ok || !two.ok) throw new Error("This should work.");
      expect(two.created).toBe(true);
      expect(two.segment.id).not.toBe(one.segment.id);
    });

    it("stops at the daily write limit of the key", async () => {
      const s = await setup(ALL, { dailyWriteLimit: 1 });
      await make(s);
      expect(await createSegmentAs(db, s.key, { name: "Two", rule: PRO })).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });
  });

  describe("listSegmentsAs", () => {
    it("lists newest first, pages with a cursor, and shows no rule", async () => {
      const s = await setup();
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) ids.push((await make(s, PRO, `Segment ${i}`)).id);
      const first = await listSegmentsAs(db, s.key, { limit: 2 });
      if (!first.ok) throw new Error("This should work.");
      expect(first.segments.map((one) => one.id)).toEqual([ids[2], ids[1]]);
      expect(first.nextCursor).not.toBeNull();
      expect(Object.keys(first.segments[0] ?? {}).sort()).toEqual([
        "createdAt",
        "id",
        "name",
        "updatedAt",
      ]);
      const second = await listSegmentsAs(db, s.key, { limit: 2, cursor: first.nextCursor ?? "" });
      expect(second).toMatchObject({ ok: true, nextCursor: null });
      expect(second.ok && second.segments.map((one) => one.id)).toEqual([ids[0]]);
    });

    it("never shows the segments of another account", async () => {
      const a = await setup();
      const b = await setup();
      await make(a);
      const result = await listSegmentsAs(db, b.key, {});
      expect(result).toMatchObject({ ok: true, segments: [], nextCursor: null });
    });

    it("refuses a cursor that is not valid, and needs the segments:read scope", async () => {
      const s = await setup();
      expect(await listSegmentsAs(db, s.key, { cursor: "nonsense" })).toMatchObject({
        ok: false,
      });
      const writeOnly = await setup(["segments:write"]);
      expect(await listSegmentsAs(db, writeOnly.key, {})).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });
  });

  describe("getSegmentAs", () => {
    it("reads one segment, with its rule", async () => {
      const s = await setup();
      const made = await make(s);
      const result = await getSegmentAs(db, s.key, { segmentId: made.id });
      expect(result).toMatchObject({ ok: true, segment: { id: made.id, rule: PRO } });
    });

    it("answers not found for another account, a missing ID and a bad ID alike", async () => {
      const a = await setup();
      const b = await setup();
      const made = await make(a);
      const answers = await Promise.all(
        [made.id, `seg_${"z".repeat(24)}`, "nope"].map((segmentId) =>
          getSegmentAs(db, b.key, { segmentId }),
        ),
      );
      for (const answer of answers) {
        expect(answer).toMatchObject({
          ok: false,
          error: { code: "segment_not_found", field: "id" },
        });
      }
    });

    it("needs the segments:read scope", async () => {
      const s = await setup(["segments:write"]);
      const made = await make(s);
      expect(await getSegmentAs(db, s.key, { segmentId: made.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });
  });

  describe("updateSegmentAs", () => {
    it("changes the name and the rule, moves updatedAt and logs it by ID only", async () => {
      const s = await setup();
      const made = await make(s);
      const rule = { conditions: [{ type: "name", field: "firstName", op: "exists" }] };
      const result = await updateSegmentAs(db, s.key, {
        segmentId: made.id,
        name: "Named",
        rule,
      });
      if (!result.ok) throw new Error("This should work.");
      expect(result.changed).toBe(true);
      expect(result.segment).toMatchObject({ id: made.id, name: "Named", rule });
      expect(result.segment.updatedAt.getTime()).toBeGreaterThan(made.updatedAt.getTime());
      expect(result.segment.createdAt).toEqual(made.createdAt);
      expect(await logOf(s.accountId)).toEqual(["segment.created", "segment.updated"]);
    });

    it("changes only the field that is sent", async () => {
      const s = await setup();
      const made = await make(s);
      const renamed = await updateSegmentAs(db, s.key, { segmentId: made.id, name: "New" });
      expect(renamed).toMatchObject({ ok: true, segment: { name: "New", rule: PRO } });
    });

    it("says changed false, and writes and logs nothing, when nothing is different", async () => {
      const s = await setup();
      const made = await make(s);
      const result = await updateSegmentAs(db, s.key, {
        segmentId: made.id,
        name: " Pro users ",
        rule: PRO,
      });
      if (!result.ok) throw new Error("This should work.");
      expect(result.changed).toBe(false);
      expect(result.segment.updatedAt).toEqual(made.updatedAt);
      expect(await logOf(s.accountId)).toEqual(["segment.created"]);
    });

    it("refuses a call with nothing to change", async () => {
      const s = await setup();
      const made = await make(s);
      expect(await updateSegmentAs(db, s.key, { segmentId: made.id })).toMatchObject({
        ok: false,
        error: { code: "invalid_segment" },
      });
    });

    it("keeps the old segment when the new rule or name is refused", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeList(other);
      const made = await make(s);
      const refusals = await Promise.all([
        updateSegmentAs(db, s.key, { segmentId: made.id, name: "" }),
        updateSegmentAs(db, s.key, { segmentId: made.id, rule: { conditions: [] } }),
        updateSegmentAs(db, s.key, {
          segmentId: made.id,
          rule: { conditions: [{ type: "list", listId: theirs.id }] },
        }),
      ]);
      expect(refusals.map((r) => (r.ok ? "ok" : r.error.code))).toEqual([
        "invalid_segment",
        "invalid_segment",
        "list_not_found",
      ]);
      expect(await getSegmentAs(db, s.key, { segmentId: made.id })).toMatchObject({
        ok: true,
        segment: { name: "Pro users", rule: PRO },
      });
    });

    it("answers not found for another account and a bad ID, and changes nothing", async () => {
      const a = await setup();
      const b = await setup();
      const made = await make(a);
      for (const segmentId of [made.id, "nope", `seg_${"z".repeat(24)}`]) {
        expect(await updateSegmentAs(db, b.key, { segmentId, name: "Taken" })).toMatchObject({
          ok: false,
          error: { code: "segment_not_found" },
        });
      }
      expect(await getSegmentAs(db, a.key, { segmentId: made.id })).toMatchObject({
        segment: { name: "Pro users" },
      });
      expect(await logOf(b.accountId)).toEqual([]);
    });

    it("needs the segments:write scope, and stops at the daily limit", async () => {
      const s = await setup(["segments:read"]);
      expect(await updateSegmentAs(db, s.key, { segmentId: "seg_x", name: "A" })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      const limited = await setup(ALL, { dailyWriteLimit: 1 });
      const made = await make(limited);
      expect(
        await updateSegmentAs(db, limited.key, { segmentId: made.id, name: "B" }),
      ).toMatchObject({ ok: false, error: { code: "key_limit_reached" } });
    });
  });

  describe("countSegmentAs, and who a rule matches", () => {
    it("counts the people that match, and the ones that a broadcast would reach", async () => {
      const s = await setup();
      await person(s, { attributes: { plan: "pro" } });
      await person(s, { attributes: { plan: "pro" } });
      // Matches, but has no stored opt-in.
      await person(s, { attributes: { plan: "pro" }, subscriptionStatus: "never_subscribed" });
      await person(s, { attributes: { plan: "pro" }, subscriptionStatus: "unsubscribed" });
      // Matches and has an opt-in, but the address is blocked.
      const blocked = await person(s, { attributes: { plan: "pro" } });
      await db.insert(suppressions).values({
        accountId: s.accountId,
        email: blocked.email,
        reason: "bounce",
        scope: "all",
      });
      await person(s, { attributes: { plan: "free" } });
      expect(await counts(s, PRO)).toEqual({ matching: 5, reachable: 2 });
    });

    it("gives only numbers, and the ID of the segment", async () => {
      const s = await setup();
      const made = await make(s);
      const result = await countSegmentAs(db, s.key, { segmentId: made.id });
      if (!result.ok) throw new Error("This should work.");
      expect(result.count).toEqual({ id: made.id, matching: 0, reachable: 0 });
    });

    it("never counts the contacts of another account", async () => {
      const a = await setup();
      const b = await setup();
      await person(a, { attributes: { plan: "pro" } });
      expect(await counts(b, PRO)).toEqual({ matching: 0, reachable: 0 });
    });

    it("answers not found for another account's segment, and needs segments:read", async () => {
      const a = await setup();
      const b = await setup();
      const made = await make(a);
      expect(await countSegmentAs(db, b.key, { segmentId: made.id })).toMatchObject({
        ok: false,
        error: { code: "segment_not_found" },
      });
      const writeOnly = await setup(["segments:write"]);
      const own = await make(writeOnly);
      expect(await countSegmentAs(db, writeOnly.key, { segmentId: own.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });

    it("matches a list condition: only members of that list", async () => {
      const s = await setup();
      const list = await makeList(s);
      const other = await makeList(s, "Other list");
      const on = await person(s);
      const onOther = await person(s);
      await person(s);
      await db.insert(listMembers).values([
        { accountId: s.accountId, listId: list.id, contactId: on.id },
        { accountId: s.accountId, listId: other.id, contactId: onOther.id },
      ]);
      expect(await counts(s, { conditions: [{ type: "list", listId: list.id }] })).toEqual({
        matching: 1,
        reachable: 1,
      });
    });

    it("matches an equals condition exactly: case counts, and a person with no field is out", async () => {
      const s = await setup();
      await person(s, { attributes: { plan: "pro" } });
      await person(s, { attributes: { plan: "Pro" } });
      await person(s, { attributes: { plan: "pro " } });
      await person(s, { attributes: { other: "pro" } });
      await person(s);
      expect(await counts(s, PRO)).toEqual({ matching: 1, reachable: 1 });
    });

    it("matches not_equals: a different value, or no field at all", async () => {
      const s = await setup();
      await person(s, { attributes: { plan: "pro" } });
      await person(s, { attributes: { plan: "free" } });
      await person(s, { attributes: { plan: "Pro" } });
      await person(s, { attributes: { other: "x" } });
      await person(s);
      const rule = {
        conditions: [{ type: "attribute", name: "plan", op: "not_equals", value: "pro" }],
      };
      expect(await counts(s, rule)).toEqual({ matching: 4, reachable: 4 });
    });

    it("matches exists and missing on a custom field", async () => {
      const s = await setup();
      await person(s, { attributes: { city: "Pune" } });
      await person(s, { attributes: { city: "" } });
      await person(s, { attributes: { plan: "pro" } });
      await person(s);
      const exists = { conditions: [{ type: "attribute", name: "city", op: "exists" }] };
      const missing = { conditions: [{ type: "attribute", name: "city", op: "missing" }] };
      expect((await counts(s, exists)).matching).toBe(2);
      expect((await counts(s, missing)).matching).toBe(2);
    });

    it("treats a value with quotes or SQL words as plain text", async () => {
      const s = await setup();
      const odd = "x' or '1'='1";
      await person(s, { attributes: { plan: odd } });
      await person(s, { attributes: { plan: "pro" } });
      const rule = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: odd }] };
      expect((await counts(s, rule)).matching).toBe(1);
    });

    it("matches a name condition: a first name or last name that is set, or not", async () => {
      const s = await setup();
      await person(s, { firstName: "Ann", lastName: "Lee" });
      await person(s, { firstName: "Bo" });
      await person(s, { lastName: "Cruz" });
      await person(s);
      const has = (field: string, op: string) => ({ conditions: [{ type: "name", field, op }] });
      expect((await counts(s, has("firstName", "exists"))).matching).toBe(2);
      expect((await counts(s, has("firstName", "missing"))).matching).toBe(2);
      expect((await counts(s, has("lastName", "exists"))).matching).toBe(2);
      expect((await counts(s, has("lastName", "missing"))).matching).toBe(2);
    });

    it("matches an added condition: since counts, until does not", async () => {
      const s = await setup();
      await person(s, { createdAt: new Date("2026-11-30T23:59:59.999Z") });
      await person(s, { createdAt: new Date("2026-12-01T00:00:00.000Z") });
      await person(s, { createdAt: new Date("2026-12-15T12:00:00.000Z") });
      await person(s, { createdAt: new Date("2026-12-31T00:00:00.000Z") });
      const between = {
        conditions: [
          { type: "added", since: "2026-12-01T00:00:00Z", until: "2026-12-31T00:00:00Z" },
        ],
      };
      const since = { conditions: [{ type: "added", since: "2026-12-01T00:00:00Z" }] };
      const until = { conditions: [{ type: "added", until: "2026-12-01T00:00:00Z" }] };
      expect((await counts(s, between)).matching).toBe(2);
      expect((await counts(s, since)).matching).toBe(3);
      expect((await counts(s, until)).matching).toBe(1);
    });

    it("needs every condition: the conditions are joined with AND", async () => {
      const s = await setup();
      const list = await makeList(s);
      const both = await person(s, { attributes: { plan: "pro" }, firstName: "Ann" });
      const onlyList = await person(s, { attributes: { plan: "free" }, firstName: "Bo" });
      const onlyPlan = await person(s, { attributes: { plan: "pro" }, firstName: "Cy" });
      await db.insert(listMembers).values([
        { accountId: s.accountId, listId: list.id, contactId: both.id },
        { accountId: s.accountId, listId: list.id, contactId: onlyList.id },
      ]);
      void onlyPlan;
      const rule = {
        conditions: [
          { type: "list", listId: list.id },
          PRO.conditions[0],
          { type: "name", field: "firstName", op: "exists" },
        ],
      };
      expect((await counts(s, rule)).matching).toBe(1);
    });

    it("treats a rule that names a deleted list as matching nobody", async () => {
      const s = await setup();
      const list = await makeList(s);
      const member = await person(s);
      await db
        .insert(listMembers)
        .values({ accountId: s.accountId, listId: list.id, contactId: member.id });
      const made = await make(s, { conditions: [{ type: "list", listId: list.id }] });
      await db.delete(listMembers).where(eq(listMembers.listId, list.id));
      await db.delete(lists).where(eq(lists.id, list.id));
      const result = await countSegmentAs(db, s.key, { segmentId: made.id });
      expect(result).toMatchObject({ ok: true, count: { matching: 0, reachable: 0 } });
    });
  });

  describe("the segmentId filter of listContactsAs", () => {
    it("lists only the contacts that meet the rule, newest first", async () => {
      const s = await setup();
      const first = await person(s, { attributes: { plan: "pro" } });
      await person(s, { attributes: { plan: "free" } });
      const third = await person(s, { attributes: { plan: "pro" } });
      const made = await make(s);
      const result = await listContactsAs(db, s.key, { segmentId: made.id });
      if (!result.ok) throw new Error("This should work.");
      expect(result.contacts.map((one) => one.id)).toEqual([third.id, first.id]);
    });

    it("works with the other filters and with a cursor", async () => {
      const s = await setup();
      for (let i = 0; i < 3; i++) await person(s, { attributes: { plan: "pro" } });
      await person(s, { attributes: { plan: "pro" }, subscriptionStatus: "unsubscribed" });
      const made = await make(s);
      const pageOne = await listContactsAs(db, s.key, {
        segmentId: made.id,
        subscriptionStatus: "subscribed",
        limit: 2,
      });
      if (!pageOne.ok) throw new Error("This should work.");
      expect(pageOne.contacts).toHaveLength(2);
      const pageTwo = await listContactsAs(db, s.key, {
        segmentId: made.id,
        subscriptionStatus: "subscribed",
        limit: 2,
        cursor: pageOne.nextCursor ?? "",
      });
      expect(pageTwo.ok && pageTwo.contacts).toHaveLength(1);
    });

    it("answers segment_not_found for another account's segment and a missing one", async () => {
      const a = await setup();
      const b = await setup();
      const made = await make(a);
      for (const segmentId of [made.id, `seg_${"z".repeat(24)}`, "nope"]) {
        expect(await listContactsAs(db, b.key, { segmentId })).toMatchObject({
          ok: false,
          error: { code: "segment_not_found", field: "segmentId" },
        });
      }
    });

    it("still needs the contacts:read scope", async () => {
      const s = await setup(["segments:read", "segments:write"]);
      const made = await make(s);
      expect(await listContactsAs(db, s.key, { segmentId: made.id })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });
  });
});
