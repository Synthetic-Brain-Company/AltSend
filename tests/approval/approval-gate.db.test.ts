import { afterAll, describe, expect, it } from "vitest";
import {
  type ApprovalKind,
  decideApprovalAs,
  type KeyCaller,
  openApproval,
  type PersonCaller,
  useApproval,
} from "../../packages/core/src/index.ts";
import {
  accounts,
  activityLogEntries,
  approvalKind,
  approvalRequests,
  createDb,
  eq,
} from "../../packages/db/src/index.ts";

// "Agents prepare, people approve" (CLAUDE.md, rule 2, D-098), told as stories. Each story runs
// against a real Postgres. Needs a migrated database: set DATABASE_URL (see `pnpm test:db`).
// biome-ignore lint/suspicious/noUndeclaredEnvVars: the test database address, as in the other db tests.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("agents prepare, people approve", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Approval Story ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const owner = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleowner",
    role: "owner",
  });
  // A key with every scope that exists. It is the strongest key a customer can make.
  const strongestKey = (accountId: string): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes: [
      "emails:send",
      "emails:read",
      "contacts:read",
      "domains:read",
      "activity:read",
      "keys:read",
      "contacts:write",
      "contacts:subscribe",
      "approvals:read",
    ],
  });

  const ask = (accountId: string, kind: ApprovalKind, actor: "agent" | "key") =>
    openApproval(db, {
      accountId,
      actor: { type: actor, id: "key_example" },
      kind,
      subjectType: "thing",
      subjectId: "thing_example",
      summary: "An agent prepared this action.",
    });
  const run = (accountId: string, kind: ApprovalKind) =>
    useApproval(db, {
      accountId,
      actor: { type: "system" },
      kind,
      subjectType: "thing",
      subjectId: "thing_example",
    });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(approvalRequests).where(eq(approvalRequests.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it.each(approvalKind.enumValues)(
    "for %s: the agent asks, nothing runs, a person approves, the action runs once",
    async (kind) => {
      const account = await makeAccount();
      const asked = await ask(account, kind, "agent");
      expect(asked).toMatchObject({ ok: true, status: "pending" });
      if (!asked.ok) return;
      // Asking does not run the action.
      expect(await run(account, kind)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      // The agent's own key, with every scope, cannot approve.
      expect(
        await decideApprovalAs(db, strongestKey(account), {
          approvalId: asked.approvalId,
          decision: "approve",
        }),
      ).toMatchObject({ ok: false, error: { code: "missing_role" } });
      expect(await run(account, kind)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
      // A person approves. Now it runs, and only once.
      expect(
        await decideApprovalAs(db, owner(account), {
          approvalId: asked.approvalId,
          decision: "approve",
        }),
      ).toMatchObject({
        ok: true,
        status: "approved",
      });
      expect(await run(account, kind)).toEqual({ ok: true, approvalId: asked.approvalId });
      expect(await run(account, kind)).toMatchObject({
        ok: false,
        error: { code: "approval_required" },
      });
    },
  );

  it("never runs a rejected action", async () => {
    const account = await makeAccount();
    const asked = await ask(account, "broadcast_send", "agent");
    if (!asked.ok) throw new Error("Setup failed.");
    await decideApprovalAs(db, owner(account), {
      approvalId: asked.approvalId,
      decision: "reject",
    });
    expect(await run(account, "broadcast_send")).toMatchObject({
      ok: false,
      error: { code: "approval_required" },
    });
  });

  it("does not let an approval in one account run an action in another", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const asked = await ask(mine, "domain_change", "key");
    if (!asked.ok) throw new Error("Setup failed.");
    await decideApprovalAs(db, owner(mine), { approvalId: asked.approvalId, decision: "approve" });
    expect(await run(theirs, "domain_change")).toMatchObject({
      ok: false,
      error: { code: "approval_required" },
    });
    // An owner of another account cannot approve this account's request either.
    const other = await ask(mine, "release_hold", "agent");
    if (!other.ok) throw new Error("Setup failed.");
    expect(
      await decideApprovalAs(db, owner(theirs), {
        approvalId: other.approvalId,
        decision: "approve",
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "approval_not_found" },
    });
  });

  it("writes every step to the activity log, with the actor of each step", async () => {
    const account = await makeAccount();
    const asked = await ask(account, "contact_import", "agent");
    if (!asked.ok) throw new Error("Setup failed.");
    await decideApprovalAs(db, owner(account), {
      approvalId: asked.approvalId,
      decision: "approve",
    });
    await run(account, "contact_import");
    const rows = await db
      .select({
        action: activityLogEntries.action,
        actorType: activityLogEntries.actorType,
        actorId: activityLogEntries.actorId,
        targetId: activityLogEntries.targetId,
      })
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, account));
    const byAction = Object.fromEntries(rows.map((row) => [row.action, row]));
    expect(Object.keys(byAction).sort()).toEqual([
      "approval.approved.contact_import",
      "approval.requested.contact_import",
      "approval.used.contact_import",
    ]);
    expect(byAction["approval.requested.contact_import"]).toMatchObject({
      actorType: "agent",
      actorId: "key_example",
      targetId: asked.approvalId,
    });
    expect(byAction["approval.approved.contact_import"]).toMatchObject({
      actorType: "person",
      actorId: "usr_exampleowner",
      targetId: asked.approvalId,
    });
    expect(byAction["approval.used.contact_import"]).toMatchObject({
      actorType: "system",
      targetId: asked.approvalId,
    });
  });

  it("holds an approval for exactly one subject", async () => {
    const account = await makeAccount();
    const asked = await ask(account, "broadcast_send", "agent");
    if (!asked.ok) throw new Error("Setup failed.");
    await decideApprovalAs(db, owner(account), {
      approvalId: asked.approvalId,
      decision: "approve",
    });
    const otherSubject = await useApproval(db, {
      accountId: account,
      actor: { type: "system" },
      kind: "broadcast_send",
      subjectType: "thing",
      subjectId: "thing_other",
    });
    expect(otherSubject).toMatchObject({ ok: false, error: { code: "approval_required" } });
    expect((await run(account, "broadcast_send")).ok).toBe(true);
  });
});
