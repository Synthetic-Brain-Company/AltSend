import { accounts, activityLogEntries, approvalRequests, createDb, eq } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import {
  type ApprovalKind,
  decideApprovalAs,
  getApprovalAs,
  listApprovalsAs,
  openApproval,
  useApproval,
} from "./approvals.js";
import type { PersonCaller, PersonRole } from "./person-caller.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("the approval gate", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Approvals ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const person = (accountId: string, role: PersonRole = "owner"): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role,
  });
  const key = (accountId: string, scopes: KeyCaller["scopes"] = ["approvals:read"]): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  async function open(
    accountId: string,
    options: {
      kind?: ApprovalKind;
      subjectId?: string;
      actorType?: "agent" | "key" | "person";
    } = {},
  ) {
    const result = await openApproval(db, {
      accountId,
      actor: { type: options.actorType ?? "agent", id: "key_example" },
      kind: options.kind ?? "broadcast_send",
      subjectType: "broadcast",
      subjectId: options.subjectId ?? "bct_example",
      summary: "Send the spring sale email to 120 people.",
    });
    if (!result.ok) throw new Error(`Setup failed: ${result.error.code}`);
    return result;
  }

  const use = (
    accountId: string,
    subjectId = "bct_example",
    kind: ApprovalKind = "broadcast_send",
  ) =>
    useApproval(db, {
      accountId,
      actor: { type: "system" },
      kind,
      subjectType: "broadcast",
      subjectId,
    });

  const actions = async (accountId: string) =>
    (
      await db
        .select({ action: activityLogEntries.action })
        .from(activityLogEntries)
        .where(eq(activityLogEntries.accountId, accountId))
    )
      .map((row) => row.action)
      .sort();

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(approvalRequests).where(eq(approvalRequests.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  describe("openApproval", () => {
    it("saves a pending request and writes one log entry, and sends nothing", async () => {
      const account = await makeAccount();
      const result = await open(account);
      expect(result).toMatchObject({ status: "pending", created: true });
      expect(result.approvalId).toMatch(/^apr_[0-9A-Za-z]{24}$/);
      expect(await actions(account)).toEqual(["approval.requested.broadcast_send"]);
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, result.approvalId));
      expect(row).toMatchObject({
        accountId: account,
        kind: "broadcast_send",
        status: "pending",
        subjectType: "broadcast",
        subjectId: "bct_example",
        requestedByType: "agent",
        requestedById: "key_example",
        decidedAt: null,
        decidedById: null,
        usedAt: null,
      });
    });

    it("gives the same request when the same action is asked twice, and logs once", async () => {
      const account = await makeAccount();
      const first = await open(account);
      const second = await open(account);
      expect(second).toMatchObject({
        approvalId: first.approvalId,
        status: "pending",
        created: false,
      });
      expect(await actions(account)).toEqual(["approval.requested.broadcast_send"]);
    });

    it("gives one request when the same action is asked five times at once", async () => {
      const account = await makeAccount();
      const results = await Promise.all(Array.from({ length: 5 }, () => open(account)));
      expect(new Set(results.map((r) => r.approvalId)).size).toBe(1);
      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(await actions(account)).toEqual(["approval.requested.broadcast_send"]);
    });

    it("keeps a request for another kind, another subject or another account apart", async () => {
      const account = await makeAccount();
      const other = await makeAccount();
      const base = await open(account);
      const kind = await open(account, { kind: "release_hold" });
      const subject = await open(account, { subjectId: "bct_other" });
      const foreign = await open(other);
      expect(new Set([base, kind, subject, foreign].map((r) => r.approvalId)).size).toBe(4);
    });

    it("gives the approved request back while it is not used, and a new one after it was used", async () => {
      const account = await makeAccount();
      const first = await open(account);
      await decideApprovalAs(db, person(account), {
        approvalId: first.approvalId,
        decision: "approve",
      });
      const again = await open(account);
      expect(again).toMatchObject({
        approvalId: first.approvalId,
        status: "approved",
        created: false,
      });
      expect((await use(account)).ok).toBe(true);
      const next = await open(account);
      expect(next.created).toBe(true);
      expect(next.approvalId).not.toBe(first.approvalId);
      expect(next.status).toBe("pending");
    });

    it("lets a rejected request be asked again as a new request", async () => {
      const account = await makeAccount();
      const first = await open(account);
      await decideApprovalAs(db, person(account), {
        approvalId: first.approvalId,
        decision: "reject",
      });
      const next = await open(account);
      expect(next.created).toBe(true);
      expect(next.approvalId).not.toBe(first.approvalId);
    });

    it.each([
      ["subjectType", { subjectType: "Broadcast" }],
      ["subjectType", { subjectType: "" }],
      ["subjectType", { subjectType: "1broadcast" }],
      ["subjectType", { subjectType: `a${"b".repeat(40)}` }],
      ["subjectId", { subjectId: "" }],
      ["subjectId", { subjectId: "has space" }],
      ["subjectId", { subjectId: "person@example.org" }],
      ["subjectId", { subjectId: "a".repeat(101) }],
      ["summary", { summary: "" }],
      ["summary", { summary: "   " }],
      ["summary", { summary: "a".repeat(301) }],
      ["summary", { summary: "two\nlines" }],
      ["summary", { summary: "tab\there" }],
    ])("refuses a bad %s without saving anything", async (field, change) => {
      const account = await makeAccount();
      const result = await openApproval(db, {
        accountId: account,
        actor: { type: "agent" },
        kind: "broadcast_send",
        subjectType: "broadcast",
        subjectId: "bct_example",
        summary: "A plain sentence.",
        ...change,
      });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_approval", field } });
      expect(await actions(account)).toEqual([]);
    });

    it("takes a summary of exactly 300 characters and trims the edges", async () => {
      const account = await makeAccount();
      const result = await openApproval(db, {
        accountId: account,
        actor: { type: "person", id: "usr_exampleuser" },
        kind: "domain_change",
        subjectType: "domain",
        subjectId: "dom_example",
        summary: `  ${"a".repeat(300)}  `,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const [row] = await db
        .select({ summary: approvalRequests.summary })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, result.approvalId));
      expect(row?.summary).toBe("a".repeat(300));
    });
  });

  describe("decideApprovalAs", () => {
    it.each(["owner", "admin"] as const)("lets an %s approve and logs it", async (role) => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      const result = await decideApprovalAs(db, person(account, role), {
        approvalId,
        decision: "approve",
        note: "  Looks right.  ",
      });
      expect(result).toEqual({ ok: true, status: "approved", changed: true });
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row).toMatchObject({
        status: "approved",
        decidedById: "usr_exampleuser",
        decisionNote: "Looks right.",
        usedAt: null,
      });
      expect(row?.decidedAt).toBeInstanceOf(Date);
      expect(await actions(account)).toEqual([
        "approval.approved.broadcast_send",
        "approval.requested.broadcast_send",
      ]);
    });

    it("lets a person reject, with no note", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      const result = await decideApprovalAs(db, person(account), {
        approvalId,
        decision: "reject",
      });
      expect(result).toEqual({ ok: true, status: "rejected", changed: true });
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row).toMatchObject({ status: "rejected", decisionNote: null });
      expect(await actions(account)).toContain("approval.rejected.broadcast_send");
    });

    it("stores no note when the note is only spaces", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "approve", note: "   " });
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row?.decisionNote).toBeNull();
    });

    it.each(["developer", "marketer"] as const)(
      "refuses a %s and changes nothing",
      async (role) => {
        const account = await makeAccount();
        const { approvalId } = await open(account);
        const result = await decideApprovalAs(db, person(account, role), {
          approvalId,
          decision: "approve",
        });
        expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
        const [row] = await db
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, approvalId));
        expect(row?.status).toBe("pending");
        expect(await actions(account)).toEqual(["approval.requested.broadcast_send"]);
      },
    );

    it("refuses every key, even one with every scope, and the agent that asked", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account, { actorType: "key" });
      const allScopes = key(account, [
        "emails:send",
        "emails:read",
        "contacts:read",
        "domains:read",
        "activity:read",
        "keys:read",
        "contacts:write",
        "contacts:subscribe",
        "approvals:read",
      ]);
      for (const decision of ["approve", "reject"] as const) {
        const result = await decideApprovalAs(db, allScopes, { approvalId, decision });
        expect(result).toMatchObject({ ok: false, error: { code: "missing_role" } });
      }
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row?.status).toBe("pending");
    });

    it("answers approval_not_found for a request of another account, and for one that does not exist", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const { approvalId } = await open(theirs);
      const foreign = await decideApprovalAs(db, person(mine), { approvalId, decision: "approve" });
      const missing = await decideApprovalAs(db, person(mine), {
        approvalId: `apr_${"A".repeat(24)}`,
        decision: "approve",
      });
      const badShape = await decideApprovalAs(db, person(mine), {
        approvalId: "nonsense",
        decision: "approve",
      });
      expect(foreign).toEqual(missing);
      expect(badShape).toEqual(missing);
      expect(foreign).toMatchObject({
        ok: false,
        error: { code: "approval_not_found", field: "id" },
      });
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row?.status).toBe("pending");
    });

    it("is safe to send twice: the same decision again changes nothing and logs once", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "approve" });
      const again = await decideApprovalAs(db, person(account), {
        approvalId,
        decision: "approve",
      });
      expect(again).toEqual({ ok: true, status: "approved", changed: false });
      expect(
        (await actions(account)).filter((a) => a.startsWith("approval.approved")),
      ).toHaveLength(1);
    });

    it("refuses the other decision once one was made", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "reject" });
      const result = await decideApprovalAs(db, person(account), {
        approvalId,
        decision: "approve",
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "approval_already_decided", field: "id" },
      });
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row?.status).toBe("rejected");
    });

    it("lets only one of five calls at once decide, and logs once", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          decideApprovalAs(db, person(account), { approvalId, decision: "approve" }),
        ),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1);
      expect(
        (await actions(account)).filter((a) => a.startsWith("approval.approved")),
      ).toHaveLength(1);
    });

    it("refuses a note that is too long or has a control character", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      for (const note of ["a".repeat(301), "two\nlines"]) {
        const result = await decideApprovalAs(db, person(account), {
          approvalId,
          decision: "approve",
          note,
        });
        expect(result).toMatchObject({ ok: false, error: { code: "invalid_note", field: "note" } });
      }
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row?.status).toBe("pending");
      const ok = await decideApprovalAs(db, person(account), {
        approvalId,
        decision: "approve",
        note: "a".repeat(300),
      });
      expect(ok.ok).toBe(true);
    });
  });

  describe("useApproval", () => {
    it("refuses when there is no request at all", async () => {
      const account = await makeAccount();
      expect(await use(account)).toMatchObject({ ok: false, error: { code: "approval_required" } });
    });

    it("refuses while the request is pending, and after it was rejected", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      expect(await use(account)).toMatchObject({ ok: false, error: { code: "approval_required" } });
      await decideApprovalAs(db, person(account), { approvalId, decision: "reject" });
      expect(await use(account)).toMatchObject({ ok: false, error: { code: "approval_required" } });
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row?.usedAt).toBeNull();
    });

    it("runs once after approval, logs the use, and then refuses", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "approve" });
      expect(await use(account)).toEqual({ ok: true, approvalId });
      expect(await use(account)).toMatchObject({ ok: false, error: { code: "approval_required" } });
      const [row] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(row?.usedAt).toBeInstanceOf(Date);
      expect(await actions(account)).toEqual([
        "approval.approved.broadcast_send",
        "approval.requested.broadcast_send",
        "approval.used.broadcast_send",
      ]);
    });

    it("lets only one of five calls at once use the approval", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "approve" });
      const results = await Promise.all(Array.from({ length: 5 }, () => use(account)));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect((await actions(account)).filter((a) => a.startsWith("approval.used"))).toHaveLength(1);
    });

    it("does not let an approval for one subject, kind or account run another", async () => {
      const account = await makeAccount();
      const other = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "approve" });
      expect(await use(account, "bct_other")).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(await use(account, "bct_example", "release_hold")).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      expect(await use(other)).toMatchObject({ ok: false, error: { code: "approval_required" } });
      expect((await use(account)).ok).toBe(true);
    });

    it("does not let an approval for one kind of subject run another kind with the same ID", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "approve" });
      const otherType = await useApproval(db, {
        accountId: account,
        actor: { type: "system" },
        kind: "broadcast_send",
        subjectType: "template",
        subjectId: "bct_example",
      });
      expect(otherType).toMatchObject({ ok: false, error: { code: "approval_required" } });
      expect((await use(account)).ok).toBe(true);
    });

    it("rolls back with the action: a failed action leaves the approval unused", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), { approvalId, decision: "approve" });
      await expect(
        db.transaction(async (tx) => {
          const used = await useApproval(tx, {
            accountId: account,
            actor: { type: "system" },
            kind: "broadcast_send",
            subjectType: "broadcast",
            subjectId: "bct_example",
          });
          expect(used.ok).toBe(true);
          throw new Error("The action failed.");
        }),
      ).rejects.toThrow("The action failed.");
      expect((await use(account)).ok).toBe(true);
    });
  });

  describe("reading", () => {
    it("lists newest first, with every field, and pages with the cursor", async () => {
      const account = await makeAccount();
      const a = await open(account, { subjectId: "bct_a" });
      const b = await open(account, { subjectId: "bct_b", kind: "release_hold" });
      const c = await open(account, { subjectId: "bct_c" });
      const all: string[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const result = await listApprovalsAs(db, key(account), {
          limit: 1,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!result.ok) throw new Error("The page failed.");
        all.push(...result.approvals.map((x) => x.id));
        if (result.nextCursor === null) break;
        cursor = result.nextCursor;
      }
      expect(all).toEqual([c.approvalId, b.approvalId, a.approvalId]);
      const page = await listApprovalsAs(db, key(account), {});
      expect(page.ok && page.approvals[0]).toEqual({
        id: c.approvalId,
        kind: "broadcast_send",
        status: "pending",
        subjectType: "broadcast",
        subjectId: "bct_c",
        summary: "Send the spring sale email to 120 people.",
        requestedByType: "agent",
        requestedById: "key_example",
        createdAt: expect.any(Date),
        decidedAt: null,
        decidedById: null,
        decisionNote: null,
        usedAt: null,
      });
    });

    it("filters by status and kind, and never shows another account", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const approved = await open(mine, { subjectId: "bct_a" });
      await decideApprovalAs(db, person(mine), {
        approvalId: approved.approvalId,
        decision: "approve",
      });
      const hold = await open(mine, { subjectId: "bct_b", kind: "release_hold" });
      await open(theirs);
      const ids = async (input: Parameters<typeof listApprovalsAs>[2]) => {
        const result = await listApprovalsAs(db, key(mine), input);
        if (!result.ok) throw new Error("The page failed.");
        return result.approvals.map((x) => x.id);
      };
      expect(await ids({ status: "approved" })).toEqual([approved.approvalId]);
      expect(await ids({ status: "pending" })).toEqual([hold.approvalId]);
      expect(await ids({ status: "rejected" })).toEqual([]);
      expect(await ids({ kind: "release_hold" })).toEqual([hold.approvalId]);
      expect(await ids({})).toHaveLength(2);
      expect(await ids({ since: new Date("2999-01-01T00:00:00Z") })).toEqual([]);
      expect(await ids({ until: new Date("2000-01-01T00:00:00Z") })).toEqual([]);
      expect(
        await ids({
          since: new Date("2000-01-01T00:00:00Z"),
          until: new Date("2999-01-01T00:00:00Z"),
        }),
      ).toHaveLength(2);
    });

    it("needs the approvals:read scope for the list and for one request", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      const noScope = key(account, ["emails:read", "keys:read", "activity:read"]);
      expect(await listApprovalsAs(db, noScope, {})).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
      expect(await getApprovalAs(db, noScope, { approvalId })).toMatchObject({
        ok: false,
        error: { code: "missing_scope" },
      });
    });

    it("reads one request, and gives the same answer for another account's request and a missing one", async () => {
      const mine = await makeAccount();
      const theirs = await makeAccount();
      const own = await open(mine);
      const foreign = await open(theirs);
      const found = await getApprovalAs(db, key(mine), { approvalId: own.approvalId });
      expect(found).toMatchObject({
        ok: true,
        approval: { id: own.approvalId, status: "pending" },
      });
      const other = await getApprovalAs(db, key(mine), { approvalId: foreign.approvalId });
      const missing = await getApprovalAs(db, key(mine), { approvalId: `apr_${"A".repeat(24)}` });
      expect(other).toEqual(missing);
      expect(other).toMatchObject({
        ok: false,
        error: { code: "approval_not_found", field: "id" },
      });
    });

    it("shows who decided and when after a decision, and when the action ran", async () => {
      const account = await makeAccount();
      const { approvalId } = await open(account);
      await decideApprovalAs(db, person(account), {
        approvalId,
        decision: "approve",
        note: "Fine.",
      });
      await use(account);
      const found = await getApprovalAs(db, key(account), { approvalId });
      expect(found).toMatchObject({
        ok: true,
        approval: {
          status: "approved",
          decidedById: "usr_exampleuser",
          decisionNote: "Fine.",
          decidedAt: expect.any(Date),
          usedAt: expect.any(Date),
        },
      });
    });

    it("refuses a bad cursor and a bad limit with the usual codes", async () => {
      const account = await makeAccount();
      expect(await listApprovalsAs(db, key(account), { cursor: "nonsense" })).toMatchObject({
        ok: false,
        error: { code: "invalid_cursor" },
      });
      expect(await listApprovalsAs(db, key(account), { limit: 0 })).toMatchObject({
        ok: false,
        error: { code: "invalid_limit" },
      });
    });
  });
});
