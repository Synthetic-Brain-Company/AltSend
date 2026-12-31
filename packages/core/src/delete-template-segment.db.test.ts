import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  createDb,
  type Db,
  domains,
  eq,
  inArray,
  segments,
  senderIdentities,
  templates,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { deleteSegmentAs, deleteTemplateAs } from "./delete-template-segment.js";
import type { PersonCaller } from "./person-caller.js";
import { createSegmentAs } from "./segments.js";
import { createTemplateAs } from "./templates.js";

// Deleting a template or a segment (D-129). Needs a migrated Postgres. Run
// `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ALL: ApiKeyScope[] = ["templates:write", "templates:read", "segments:write", "segments:read"];
const RULE = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }] };

describe("deleting a template or a segment", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 10);

  async function setup(
    options: { scopes?: ApiKeyScope[]; controls?: Record<string, unknown> } = {},
  ) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Delete ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "person", id: "usr_exampleuser" },
      name: "Example key",
      scopes: options.scopes ?? ALL,
      ...options.controls,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    const key: KeyCaller = auth.caller;
    return { accountId: account.id, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  async function makeTemplate(s: Setup, name = "Welcome") {
    const made = await createTemplateAs(db, s.key, {
      name,
      subject: "Hello",
      bodyText: "Hello there.",
    });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    return made.template;
  }

  async function makeSegment(s: Setup, name = "Pro users") {
    const made = await createSegmentAs(db, s.key, { name, rule: RULE });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    return made.segment;
  }

  async function approve(s: Setup, approvalId: string) {
    const result = await decideApprovalAs(db, person(s.accountId), {
      approvalId,
      decision: "approve",
    });
    if (!result.ok) throw new Error("Setup failed.");
  }

  const requests = (accountId: string) =>
    db.select().from(approvalRequests).where(eq(approvalRequests.accountId, accountId));

  const wrap = <T extends object>(target: T, replace: Record<string, unknown>): T =>
    new Proxy(target, {
      get(t, prop) {
        if (typeof prop === "string" && prop in replace) return replace[prop];
        const value = Reflect.get(t, prop);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });

  async function logged(accountId: string, action: string) {
    const found = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, accountId));
    return found.filter((row) => row.action === action);
  }

  afterAll(async () => {
    if (accountIds.length > 0) {
      await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
      await db.delete(segments).where(inArray(segments.accountId, accountIds));
      await db.delete(templates).where(inArray(templates.accountId, accountIds));
      await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
      await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
      await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
      await db.delete(domains).where(inArray(domains.accountId, accountIds));
      await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
      await db.delete(accounts).where(inArray(accounts.id, accountIds));
    }
    await close();
  });

  describe("deleteTemplateAs", () => {
    it("needs the templates:write scope and checks the daily limit", async () => {
      const reader = await setup({ scopes: ["templates:read", "segments:write"] });
      expect(
        await deleteTemplateAs(db, reader.key, { templateId: "tpl_abcdefghijklmnopqrstuvwx" }),
      ).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      const template = await makeTemplate(s);
      expect(await deleteTemplateAs(db, s.key, { templateId: template.id })).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });

    it("answers not found for a bad ID, an unknown ID and another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeTemplate(other);
      for (const templateId of ["nope", "tpl_000000000000000000000000", theirs.id]) {
        expect(await deleteTemplateAs(db, s.key, { templateId })).toMatchObject({
          ok: false,
          error: { code: "template_not_found" },
        });
      }
      expect(await requests(s.accountId)).toEqual([]);
      expect(await db.select().from(templates).where(eq(templates.id, theirs.id))).toHaveLength(1);
    });

    it("asks a person first, and deletes nothing", async () => {
      const s = await setup();
      const template = await makeTemplate(s, "Welcome mail");
      const result = await deleteTemplateAs(db, s.key, { templateId: template.id });
      expect(result).toMatchObject({
        ok: true,
        outcome: "approval_pending",
        templateId: template.id,
      });
      expect(await db.select().from(templates).where(eq(templates.id, template.id))).toHaveLength(
        1,
      );
      const [request] = await requests(s.accountId);
      expect(request).toMatchObject({
        kind: "delete_data",
        subjectType: "template",
        subjectId: template.id,
        status: "pending",
        requestedByType: "key",
        summary: 'Delete the template "Welcome mail".',
      });
      expect(await logged(s.accountId, "template.deleted")).toEqual([]);
    });

    it("gives the same request when it is asked again", async () => {
      const s = await setup();
      const template = await makeTemplate(s);
      const first = await deleteTemplateAs(db, s.key, { templateId: template.id });
      const again = await deleteTemplateAs(db, s.key, { templateId: template.id });
      expect(again).toEqual(first);
      expect(await requests(s.accountId)).toHaveLength(1);
    });

    it("refuses a key in the mode blocked without saving a request", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      const template = await makeTemplate(s);
      expect(await deleteTemplateAs(db, s.key, { templateId: template.id })).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(await requests(s.accountId)).toEqual([]);
    });

    it("deletes after a person approved, once, and logs it by ID", async () => {
      const s = await setup();
      const template = await makeTemplate(s);
      const asked = await deleteTemplateAs(db, s.key, { templateId: template.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteTemplateAs(db, s.key, { templateId: template.id })).toEqual({
        ok: true,
        outcome: "deleted",
        templateId: template.id,
      });
      expect(await db.select().from(templates).where(eq(templates.id, template.id))).toEqual([]);
      const [used] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(used?.usedAt).not.toBeNull();
      const [entry] = await logged(s.accountId, "template.deleted");
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "template",
        targetId: template.id,
      });
      expect(await deleteTemplateAs(db, s.key, { templateId: template.id })).toMatchObject({
        ok: false,
        error: { code: "template_not_found" },
      });
    });

    it("does not use an approval for another template", async () => {
      const s = await setup();
      const one = await makeTemplate(s, "One");
      const two = await makeTemplate(s, "Two");
      const asked = await deleteTemplateAs(db, s.key, { templateId: one.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteTemplateAs(db, s.key, { templateId: two.id })).toMatchObject({
        ok: true,
        outcome: "approval_pending",
      });
      expect(await db.select().from(templates).where(eq(templates.id, two.id))).toHaveLength(1);
    });

    it("does not use an approval of another account", async () => {
      const s = await setup();
      const other = await setup();
      const mine = await makeTemplate(s, "Same");
      const theirs = await makeTemplate(other, "Same");
      const asked = await deleteTemplateAs(db, s.key, { templateId: mine.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteTemplateAs(db, other.key, { templateId: theirs.id })).toMatchObject({
        ok: true,
        outcome: "approval_pending",
      });
      expect(await db.select().from(templates).where(eq(templates.id, theirs.id))).toHaveLength(1);
    });

    it("gives the approval back when the template is gone at the moment of the delete", async () => {
      const s = await setup();
      const template = await makeTemplate(s);
      const asked = await deleteTemplateAs(db, s.key, { templateId: template.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const racing = wrap(db, {
        transaction: async (inner: Parameters<Db["transaction"]>[0]) => {
          await db.delete(templates).where(eq(templates.id, template.id));
          return db.transaction(inner);
        },
      });
      expect(await deleteTemplateAs(racing, s.key, { templateId: template.id })).toMatchObject({
        ok: false,
        error: { code: "template_not_found" },
      });
      const [kept] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(kept).toMatchObject({ status: "approved", usedAt: null });
      expect(await logged(s.accountId, "template.deleted")).toEqual([]);
    });

    it("asks nothing when the template is deleted at the same moment", async () => {
      const s = await setup();
      const template = await makeTemplate(s);
      const racing = wrap(db, {
        transaction: async (inner: Parameters<Db["transaction"]>[0]) => {
          const outcome = await db.transaction(inner);
          await db.delete(templates).where(eq(templates.id, template.id));
          return outcome;
        },
      });
      expect(await deleteTemplateAs(racing, s.key, { templateId: template.id })).toMatchObject({
        ok: false,
        error: { code: "template_not_found" },
      });
      expect(await requests(s.accountId)).toEqual([]);
    });
  });

  describe("deleteSegmentAs", () => {
    async function makeBroadcast(s: Setup, segmentId: string) {
      const [domain] = await db
        .insert(domains)
        .values({
          accountId: s.accountId,
          name: `sg${counter}-${run}.example.com`,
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
        segmentId,
        audienceRule: RULE,
      });
    }

    it("needs the segments:write scope and checks the daily limit", async () => {
      const reader = await setup({ scopes: ["segments:read", "templates:write"] });
      expect(
        await deleteSegmentAs(db, reader.key, { segmentId: "seg_abcdefghijklmnopqrstuvwx" }),
      ).toMatchObject({ ok: false, error: { code: "missing_scope" } });
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      const segment = await makeSegment(s);
      expect(await deleteSegmentAs(db, s.key, { segmentId: segment.id })).toMatchObject({
        ok: false,
        error: { code: "key_limit_reached" },
      });
    });

    it("answers not found for a bad ID, an unknown ID and another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeSegment(other);
      for (const segmentId of ["nope", "seg_000000000000000000000000", theirs.id]) {
        expect(await deleteSegmentAs(db, s.key, { segmentId })).toMatchObject({
          ok: false,
          error: { code: "segment_not_found" },
        });
      }
      expect(await requests(s.accountId)).toEqual([]);
      expect(await db.select().from(segments).where(eq(segments.id, theirs.id))).toHaveLength(1);
    });

    it("asks a person first, and deletes nothing", async () => {
      const s = await setup();
      const segment = await makeSegment(s, "Pro users");
      const result = await deleteSegmentAs(db, s.key, { segmentId: segment.id });
      expect(result).toMatchObject({
        ok: true,
        outcome: "approval_pending",
        segmentId: segment.id,
      });
      expect(await db.select().from(segments).where(eq(segments.id, segment.id))).toHaveLength(1);
      const [request] = await requests(s.accountId);
      expect(request).toMatchObject({
        kind: "delete_data",
        subjectType: "segment",
        subjectId: segment.id,
        status: "pending",
        requestedByType: "key",
        summary: 'Delete the segment "Pro users".',
      });
      expect(await logged(s.accountId, "segment.deleted")).toEqual([]);
    });

    it("gives the same request when it is asked again", async () => {
      const s = await setup();
      const segment = await makeSegment(s);
      const first = await deleteSegmentAs(db, s.key, { segmentId: segment.id });
      const again = await deleteSegmentAs(db, s.key, { segmentId: segment.id });
      expect(again).toEqual(first);
      expect(await requests(s.accountId)).toHaveLength(1);
    });

    it("refuses a key in the mode blocked without saving a request", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      const segment = await makeSegment(s);
      expect(await deleteSegmentAs(db, s.key, { segmentId: segment.id })).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(await requests(s.accountId)).toEqual([]);
    });

    it("deletes after a person approved, once, and logs it by ID", async () => {
      const s = await setup();
      const segment = await makeSegment(s);
      const asked = await deleteSegmentAs(db, s.key, { segmentId: segment.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteSegmentAs(db, s.key, { segmentId: segment.id })).toEqual({
        ok: true,
        outcome: "deleted",
        segmentId: segment.id,
      });
      expect(await db.select().from(segments).where(eq(segments.id, segment.id))).toEqual([]);
      const [used] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(used?.usedAt).not.toBeNull();
      const [entry] = await logged(s.accountId, "segment.deleted");
      expect(entry).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "segment",
        targetId: segment.id,
      });
      expect(await deleteSegmentAs(db, s.key, { segmentId: segment.id })).toMatchObject({
        ok: false,
        error: { code: "segment_not_found" },
      });
    });

    it("does not use an approval for another segment or another account", async () => {
      const s = await setup();
      const other = await setup();
      const one = await makeSegment(s, "One");
      const two = await makeSegment(s, "Two");
      const theirs = await makeSegment(other, "One");
      const asked = await deleteSegmentAs(db, s.key, { segmentId: one.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      expect(await deleteSegmentAs(db, s.key, { segmentId: two.id })).toMatchObject({
        ok: true,
        outcome: "approval_pending",
      });
      expect(await deleteSegmentAs(db, other.key, { segmentId: theirs.id })).toMatchObject({
        ok: true,
        outcome: "approval_pending",
      });
      expect(await db.select().from(segments).where(eq(segments.id, two.id))).toHaveLength(1);
      expect(await db.select().from(segments).where(eq(segments.id, theirs.id))).toHaveLength(1);
    });

    it("keeps a segment that a broadcast uses, and does not ask a person", async () => {
      const s = await setup();
      const segment = await makeSegment(s);
      await makeBroadcast(s, segment.id);
      expect(await deleteSegmentAs(db, s.key, { segmentId: segment.id })).toMatchObject({
        ok: false,
        error: { code: "segment_in_use", field: "id" },
      });
      expect(await requests(s.accountId)).toEqual([]);
      expect(await db.select().from(segments).where(eq(segments.id, segment.id))).toHaveLength(1);
    });

    it("keeps the segment and the approval when a broadcast appears just after the yes", async () => {
      const s = await setup();
      const segment = await makeSegment(s);
      const asked = await deleteSegmentAs(db, s.key, { segmentId: segment.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const racing = wrap(db, {
        transaction: async (inner: Parameters<Db["transaction"]>[0]) => {
          await makeBroadcast(s, segment.id);
          return db.transaction(inner);
        },
      });
      expect(await deleteSegmentAs(racing, s.key, { segmentId: segment.id })).toMatchObject({
        ok: false,
        error: { code: "segment_in_use" },
      });
      expect(await db.select().from(segments).where(eq(segments.id, segment.id))).toHaveLength(1);
      const [kept] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(kept).toMatchObject({ status: "approved", usedAt: null });
      expect(await logged(s.accountId, "segment.deleted")).toEqual([]);
    });

    it("gives the approval back when the segment is gone at the moment of the delete", async () => {
      const s = await setup();
      const segment = await makeSegment(s);
      const asked = await deleteSegmentAs(db, s.key, { segmentId: segment.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const racing = wrap(db, {
        transaction: async (inner: Parameters<Db["transaction"]>[0]) => {
          await db.delete(segments).where(eq(segments.id, segment.id));
          return db.transaction(inner);
        },
      });
      expect(await deleteSegmentAs(racing, s.key, { segmentId: segment.id })).toMatchObject({
        ok: false,
        error: { code: "segment_not_found" },
      });
      const [kept] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(kept).toMatchObject({ status: "approved", usedAt: null });
    });

    it("asks nothing when the segment is deleted at the same moment", async () => {
      const s = await setup();
      const segment = await makeSegment(s);
      const racing = wrap(db, {
        transaction: async (inner: Parameters<Db["transaction"]>[0]) => {
          const outcome = await db.transaction(inner);
          await db.delete(segments).where(eq(segments.id, segment.id));
          return outcome;
        },
      });
      expect(await deleteSegmentAs(racing, s.key, { segmentId: segment.id })).toMatchObject({
        ok: false,
        error: { code: "segment_not_found" },
      });
      expect(await requests(s.accountId)).toEqual([]);
    });
  });
});
