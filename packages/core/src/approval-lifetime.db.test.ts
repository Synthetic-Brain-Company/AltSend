import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  createDb,
  eq,
  inArray,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import {
  decideApprovalAs,
  expireApprovals,
  listApprovalsAs,
  openApproval,
  useApproval,
  withdrawApprovalAs,
} from "./approvals.js";
import type { PersonCaller } from "./person-caller.js";

// How a request ends without a person deciding on it (D-114): the key that asked withdraws it,
// or the time limit ends it. Needs a migrated Postgres. Run `pnpm db:migrate:local`, then
// `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const HOUR = 60 * 60 * 1000;
const TTL = 24 * HOUR;
const READ: ApiKeyScope[] = ["approvals:read"];

describe("how an approval request ends (D-114)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 8);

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
      .values({ name: `Example Lifetime ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const key = await makeKey(account.id, options.scopes ?? READ, options.controls);
    return { accountId: account.id, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });

  // A request that this key asked for, about a subject of its own.
  async function ask(
    s: Setup,
    options: { key?: KeyCaller; kind?: "delete_data" | "broadcast_send"; subject?: string } = {},
  ) {
    const key = options.key ?? s.key;
    const made = await openApproval(db, {
      accountId: s.accountId,
      actor: { type: "key", id: key.keyId },
      kind: options.kind ?? "delete_data",
      subjectType: "thing",
      subjectId: options.subject ?? `thing_${run}_${++counter}`,
      summary: "Remove the thing.",
    });
    if (!made.ok) throw new Error("Setup failed.");
    return made.approvalId;
  }
  async function decide(s: Setup, approvalId: string, decision: "approve" | "reject") {
    const result = await decideApprovalAs(db, person(s.accountId), { approvalId, decision });
    if (!result.ok) throw new Error("Setup failed.");
  }
  async function rowOf(id: string) {
    const [row] = await db.select().from(approvalRequests).where(eq(approvalRequests.id, id));
    if (!row) throw new Error("The request is gone.");
    return row;
  }
  // Moves the time marks of a request into the past.
  async function age(id: string, hours: { created?: number; decided?: number }) {
    await db
      .update(approvalRequests)
      .set({
        ...(hours.created === undefined
          ? {}
          : { createdAt: new Date(Date.now() - hours.created * HOUR) }),
        ...(hours.decided === undefined
          ? {}
          : { decidedAt: new Date(Date.now() - hours.decided * HOUR) }),
      })
      .where(eq(approvalRequests.id, id));
  }
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const expireNow = () => expireApprovals(db, { now: new Date(), ttlMs: TTL });

  afterAll(async () => {
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  describe("withdrawApprovalAs", () => {
    it("ends a waiting request by the key that asked, and logs it with the ID only", async () => {
      const s = await setup();
      const id = await ask(s);
      const result = await withdrawApprovalAs(db, s.key, { approvalId: id });
      expect(result).toEqual({ ok: true, status: "withdrawn", changed: true });
      const row = await rowOf(id);
      expect(row).toMatchObject({ status: "withdrawn", decidedAt: null, decidedById: null });
      expect(row.usedAt).toBeNull();
      const entries = (await logOf(s.accountId)).filter((e) => e.action.startsWith("approval.w"));
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: "approval.withdrawn.delete_data",
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "approval_request",
        targetId: id,
      });
      expect(JSON.stringify(entries)).not.toContain("Remove the thing");
    });

    it("ends an approved request that was not used, and the action can no longer run", async () => {
      const s = await setup();
      const id = await ask(s, { subject: `thing_${run}_a` });
      await decide(s, id, "approve");
      expect(await withdrawApprovalAs(db, s.key, { approvalId: id })).toMatchObject({
        ok: true,
        changed: true,
      });
      const used = await useApproval(db, {
        accountId: s.accountId,
        actor: { type: "key", id: s.key.keyId },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${run}_a`,
      });
      expect(!used.ok && used.error.code).toBe("approval_required");
      expect((await rowOf(id)).usedAt).toBeNull();
    });

    it("is safe to repeat: the second call changes nothing and writes no second entry", async () => {
      const s = await setup();
      const id = await ask(s);
      await withdrawApprovalAs(db, s.key, { approvalId: id });
      const again = await withdrawApprovalAs(db, s.key, { approvalId: id });
      expect(again).toEqual({ ok: true, status: "withdrawn", changed: false });
      expect(
        (await logOf(s.accountId)).filter((e) => e.action.startsWith("approval.w")),
      ).toHaveLength(1);
    });

    it("gives the open request back when the action is asked again, with its status", async () => {
      const s = await setup();
      const subject = `thing_${run}_open`;
      const id = await ask(s, { subject });
      const again = await openApproval(db, {
        accountId: s.accountId,
        actor: { type: "key", id: s.key.keyId },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: subject,
        summary: "Remove the thing.",
      });
      expect(again).toEqual({ ok: true, approvalId: id, status: "pending", created: false });
      await decide(s, id, "approve");
      const approved = await openApproval(db, {
        accountId: s.accountId,
        actor: { type: "key", id: s.key.keyId },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: subject,
        summary: "Remove the thing.",
      });
      expect(approved).toEqual({ ok: true, approvalId: id, status: "approved", created: false });
    });

    it("lets the same action be asked again as a new request", async () => {
      const s = await setup();
      const id = await ask(s, { subject: `thing_${run}_again` });
      await withdrawApprovalAs(db, s.key, { approvalId: id });
      const next = await openApproval(db, {
        accountId: s.accountId,
        actor: { type: "key", id: s.key.keyId },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${run}_again`,
        summary: "Remove the thing.",
      });
      expect(next).toMatchObject({ ok: true, created: true, status: "pending" });
      expect(next.ok && next.approvalId).not.toBe(id);
    });

    it("cannot be decided afterwards, and says why", async () => {
      const s = await setup();
      const id = await ask(s);
      await withdrawApprovalAs(db, s.key, { approvalId: id });
      for (const decision of ["approve", "reject"] as const) {
        const result = await decideApprovalAs(db, person(s.accountId), {
          approvalId: id,
          decision,
        });
        expect(!result.ok && result.error).toMatchObject({
          code: "approval_already_decided",
          field: "id",
        });
        expect(!result.ok && result.error.message).toContain("was withdrawn");
      }
      expect((await rowOf(id)).status).toBe("withdrawn");
    });

    it.each([
      ["rejected", "reject"],
      ["approved and used", "use"],
    ] as const)("refuses to withdraw a request that is %s", async (_state, how) => {
      const s = await setup();
      const subject = `thing_${run}_${++counter}`;
      const id = await ask(s, { subject });
      await decide(s, id, how === "reject" ? "reject" : "approve");
      if (how === "use") {
        const used = await useApproval(db, {
          accountId: s.accountId,
          actor: { type: "key", id: s.key.keyId },
          kind: "delete_data",
          subjectType: "thing",
          subjectId: subject,
        });
        expect(used.ok).toBe(true);
      }
      const result = await withdrawApprovalAs(db, s.key, { approvalId: id });
      expect(!result.ok && result.error).toMatchObject({
        code: "approval_already_decided",
        field: "id",
      });
      // The message says why: a request that was used says "used", not "approved".
      expect(!result.ok && result.error.message).toContain(
        how === "reject" ? "already rejected" : "already used",
      );
      expect((await rowOf(id)).status).toBe(how === "reject" ? "rejected" : "approved");
    });

    it("refuses to withdraw a request that already expired", async () => {
      const s = await setup();
      const id = await ask(s);
      await age(id, { created: 30 });
      await expireNow();
      const result = await withdrawApprovalAs(db, s.key, { approvalId: id });
      expect(!result.ok && result.error.code).toBe("approval_already_decided");
      expect((await rowOf(id)).status).toBe("expired");
    });

    it("gives the same answer for a request of another key, of a person, of another account, a missing one and a bad ID", async () => {
      const s = await setup();
      const otherKey = await makeKey(s.accountId, READ);
      const other = await setup();
      const byOtherKey = await ask(s, { key: otherKey });
      const byPerson = await openApproval(db, {
        accountId: s.accountId,
        actor: { type: "person", id: "usr_exampleuser" },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: `thing_${run}_person`,
        summary: "Remove the thing.",
      });
      if (!byPerson.ok) throw new Error("Setup failed.");
      const theirs = await ask(other);
      const answers = [];
      for (const approvalId of [
        byOtherKey,
        byPerson.approvalId,
        theirs,
        "apr_000000000000000000000000",
        "nope",
      ]) {
        const result = await withdrawApprovalAs(db, s.key, { approvalId });
        expect(!result.ok && result.error).toMatchObject({
          code: "approval_not_found",
          field: "id",
        });
        answers.push(JSON.stringify(result));
      }
      expect(new Set(answers).size).toBe(1);
      for (const id of [byOtherKey, byPerson.approvalId, theirs]) {
        expect((await rowOf(id)).status).toBe("pending");
      }
    });

    it("does not touch a request of another account, even when it names this key", async () => {
      const s = await setup();
      const other = await setup();
      // It cannot happen in real use, because a key ID belongs to one account. The check is the
      // account filter, not the key filter.
      const [row] = await db
        .insert(approvalRequests)
        .values({
          accountId: other.accountId,
          kind: "delete_data",
          subjectType: "thing",
          subjectId: `thing_${run}_foreign`,
          summary: "Remove the thing.",
          requestedByType: "key",
          requestedById: s.key.keyId,
        })
        .returning({ id: approvalRequests.id });
      const result = await withdrawApprovalAs(db, s.key, { approvalId: row?.id ?? "" });
      expect(!result.ok && result.error.code).toBe("approval_not_found");
      expect((await rowOf(row?.id ?? "")).status).toBe("pending");
    });

    it("needs the approvals:read scope", async () => {
      const s = await setup({ scopes: ["lists:read"] });
      const id = await ask(s);
      const result = await withdrawApprovalAs(db, s.key, { approvalId: id });
      expect(!result.ok && result.error.code).toBe("missing_scope");
      expect((await rowOf(id)).status).toBe("pending");
    });

    it("still works for a key that reached its daily limit", async () => {
      const s = await setup({ controls: { dailyWriteLimit: 1 } });
      const id = await ask(s);
      await db.insert(activityLogEntries).values({
        accountId: s.accountId,
        actorType: "key",
        actorId: s.key.keyId,
        action: "list.created",
      });
      const result = await withdrawApprovalAs(db, s.key, { approvalId: id });
      expect(result).toMatchObject({ ok: true, changed: true });
    });

    it("cannot be beaten by a use at the same moment: exactly one of the two wins", async () => {
      for (let round = 0; round < 5; round++) {
        const s = await setup();
        const subject = `thing_${run}_race${round}`;
        const id = await ask(s, { subject });
        await decide(s, id, "approve");
        const [withdrawn, used] = await Promise.all([
          withdrawApprovalAs(db, s.key, { approvalId: id }),
          useApproval(db, {
            accountId: s.accountId,
            actor: { type: "key", id: s.key.keyId },
            kind: "delete_data",
            subjectType: "thing",
            subjectId: subject,
          }),
        ]);
        expect(Number(withdrawn.ok) + Number(used.ok)).toBe(1);
        const row = await rowOf(id);
        if (withdrawn.ok) expect(row).toMatchObject({ status: "withdrawn", usedAt: null });
        else expect(row.status).toBe("approved");
      }
    });

    it("shows in the list with the status filter", async () => {
      const s = await setup();
      const id = await ask(s);
      await ask(s);
      await withdrawApprovalAs(db, s.key, { approvalId: id });
      const listed = await listApprovalsAs(db, s.key, { status: "withdrawn" });
      expect(listed.ok && listed.approvals.map((a) => a.id)).toEqual([id]);
      const waiting = await listApprovalsAs(db, s.key, { status: "pending" });
      expect(waiting.ok && waiting.approvals).toHaveLength(1);
    });
  });

  describe("expireApprovals", () => {
    it("ends a request that waited longer than the limit, and keeps a newer one", async () => {
      const s = await setup();
      const old = await ask(s);
      const fresh = await ask(s);
      await age(old, { created: 25 });
      await age(fresh, { created: 23 });
      const result = await expireNow();
      expect(result.expired).toBeGreaterThanOrEqual(1);
      expect((await rowOf(old)).status).toBe("expired");
      expect((await rowOf(fresh)).status).toBe("pending");
      const entries = (await logOf(s.accountId)).filter((e) =>
        e.action.startsWith("approval.expired"),
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: "approval.expired.delete_data",
        actorType: "system",
        actorId: null,
        targetType: "approval_request",
        targetId: old,
      });
      expect(JSON.stringify(entries)).not.toContain("Remove the thing");
    });

    it("counts an approved request from the decision, not from the ask", async () => {
      const s = await setup();
      const decidedRecently = await ask(s);
      const decidedLongAgo = await ask(s);
      await decide(s, decidedRecently, "approve");
      await decide(s, decidedLongAgo, "approve");
      await age(decidedRecently, { created: 100, decided: 1 });
      await age(decidedLongAgo, { created: 100, decided: 25 });
      await expireNow();
      expect((await rowOf(decidedRecently)).status).toBe("approved");
      expect((await rowOf(decidedLongAgo)).status).toBe("expired");
    });

    it("never touches a request that is rejected, used, withdrawn or expired already", async () => {
      const s = await setup();
      const rejected = await ask(s);
      await decide(s, rejected, "reject");
      const subject = `thing_${run}_used`;
      const used = await ask(s, { subject });
      await decide(s, used, "approve");
      await useApproval(db, {
        accountId: s.accountId,
        actor: { type: "key", id: s.key.keyId },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: subject,
      });
      const withdrawn = await ask(s);
      await withdrawApprovalAs(db, s.key, { approvalId: withdrawn });
      for (const id of [rejected, used, withdrawn]) await age(id, { created: 500, decided: 500 });
      await expireNow();
      await expireNow();
      expect((await rowOf(rejected)).status).toBe("rejected");
      const usedRow = await rowOf(used);
      expect(usedRow.status).toBe("approved");
      expect(usedRow.usedAt).toBeInstanceOf(Date);
      expect((await rowOf(withdrawn)).status).toBe("withdrawn");
      expect(
        (await logOf(s.accountId)).filter((e) => e.action.startsWith("approval.expired")),
      ).toEqual([]);
    });

    it("writes one entry once, even when it runs twice", async () => {
      const s = await setup();
      const id = await ask(s, { kind: "broadcast_send" });
      await age(id, { created: 48 });
      await expireNow();
      await expireNow();
      const entries = (await logOf(s.accountId)).filter((e) =>
        e.action.startsWith("approval.expired"),
      );
      expect(entries.map((e) => e.action)).toEqual(["approval.expired.broadcast_send"]);
    });

    it("ends the requests of every account, and writes each entry for its own account", async () => {
      const a = await setup();
      const b = await setup();
      const idA = await ask(a);
      const idB = await ask(b);
      await age(idA, { created: 30 });
      await age(idB, { created: 30 });
      await expireNow();
      expect((await rowOf(idA)).status).toBe("expired");
      expect((await rowOf(idB)).status).toBe("expired");
      const expiredIn = async (accountId: string) =>
        (await logOf(accountId))
          .filter((e) => e.action.startsWith("approval.expired"))
          .map((e) => e.targetId);
      expect(await expiredIn(a.accountId)).toEqual([idA]);
      expect(await expiredIn(b.accountId)).toEqual([idB]);
    });

    it("ends nothing when the limit is longer than any wait", async () => {
      const s = await setup();
      const id = await ask(s);
      await age(id, { created: 30 });
      await expireApprovals(db, { now: new Date(), ttlMs: 365 * 24 * HOUR });
      expect((await rowOf(id)).status).toBe("pending");
    });

    it("cannot be decided after, and says it expired", async () => {
      const s = await setup();
      const id = await ask(s);
      await age(id, { created: 30 });
      await expireNow();
      const result = await decideApprovalAs(db, person(s.accountId), {
        approvalId: id,
        decision: "approve",
      });
      expect(!result.ok && result.error.code).toBe("approval_already_decided");
      expect(!result.ok && result.error.message).toContain("expired");
      expect((await rowOf(id)).status).toBe("expired");
    });

    it("cannot be used after: an approved request that expired does not let the action run", async () => {
      const s = await setup();
      const subject = `thing_${run}_late`;
      const id = await ask(s, { subject });
      await decide(s, id, "approve");
      await age(id, { decided: 30 });
      await expireNow();
      const used = await useApproval(db, {
        accountId: s.accountId,
        actor: { type: "key", id: s.key.keyId },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: subject,
      });
      expect(!used.ok && used.error.code).toBe("approval_required");
    });

    it("lets the same action be asked again after it expired", async () => {
      const s = await setup();
      const subject = `thing_${run}_renew`;
      const id = await ask(s, { subject });
      await age(id, { created: 30 });
      await expireNow();
      const next = await openApproval(db, {
        accountId: s.accountId,
        actor: { type: "key", id: s.key.keyId },
        kind: "delete_data",
        subjectType: "thing",
        subjectId: subject,
        summary: "Remove the thing.",
      });
      expect(next).toMatchObject({ ok: true, created: true, status: "pending" });
      expect(next.ok && next.approvalId).not.toBe(id);
    });

    it("cannot be beaten by an approval at the same moment: the request ends in one state only", async () => {
      for (let round = 0; round < 5; round++) {
        const s = await setup();
        const id = await ask(s);
        await age(id, { created: 30 });
        const [decided] = await Promise.all([
          decideApprovalAs(db, person(s.accountId), { approvalId: id, decision: "approve" }),
          expireNow(),
        ]);
        const row = await rowOf(id);
        const entries = (await logOf(s.accountId)).filter((e) => e.targetId === id);
        if (decided.ok) {
          expect(row.status).toBe("approved");
          expect(entries.some((e) => e.action.startsWith("approval.expired"))).toBe(false);
          expect(entries.filter((e) => e.action.startsWith("approval.approved"))).toHaveLength(1);
        } else {
          expect(row.status).toBe("expired");
          expect(entries.some((e) => e.action.startsWith("approval.approved"))).toBe(false);
          expect(entries.filter((e) => e.action.startsWith("approval.expired"))).toHaveLength(1);
        }
      }
    });
  });
});
