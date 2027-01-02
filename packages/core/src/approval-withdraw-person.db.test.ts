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
  openApproval,
  useApproval,
  withdrawApprovalAs,
  withdrawOwnApprovalAsPerson,
} from "./approvals.js";
import type { PersonCaller } from "./person-caller.js";
import { PERSON_ROLES } from "./person-caller.js";
import { writerFor } from "./person-scopes.js";

// A signed-in person takes back a request that they asked for (D-155). Needs a migrated Postgres.
// Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("a person takes back their own approval request (D-155)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;
  const run = Math.random().toString(36).slice(2, 8);

  const personOf = (accountId: string, userId: string, role: PersonCaller["role"] = "developer") =>
    writerFor({ kind: "person", accountId, userId, role });

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Person Withdraw ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function makeKey(accountId: string): Promise<KeyCaller> {
    const scopes: ApiKeyScope[] = ["approvals:read"];
    const made = await createApiKey(db, {
      accountId,
      actor: { type: "system" },
      name: "Example key",
      scopes,
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return auth.caller;
  }

  async function ask(accountId: string, by: { type: "person" | "key"; id: string }) {
    const made = await openApproval(db, {
      accountId,
      actor: by,
      kind: "delete_data",
      subjectType: "thing",
      subjectId: `thing_${run}_${++counter}`,
      summary: "Remove the thing.",
    });
    if (!made.ok) throw new Error("Setup failed.");
    return made.approvalId;
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(approvalRequests).where(eq(approvalRequests.id, id));
    if (!row) throw new Error("The request is gone.");
    return row;
  };
  const logOf = async (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));

  afterAll(async () => {
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  it("ends the request that this person asked for, and logs the person", async () => {
    const accountId = await makeAccount();
    const id = await ask(accountId, { type: "person", id: "usr_aaaaaaaaaaaaaaaaaaaaaaaa" });
    const result = await withdrawOwnApprovalAsPerson(
      db,
      personOf(accountId, "usr_aaaaaaaaaaaaaaaaaaaaaaaa"),
      { approvalId: id },
    );
    expect(result).toEqual({ ok: true, status: "withdrawn", changed: true });
    expect((await rowOf(id)).status).toBe("withdrawn");
    const entries = (await logOf(accountId)).filter((entry) => entry.targetId === id);
    expect(entries.filter((entry) => entry.action.startsWith("approval.withdrawn"))).toMatchObject([
      {
        actorType: "person",
        actorId: "usr_aaaaaaaaaaaaaaaaaaaaaaaa",
        action: "approval.withdrawn.delete_data",
        targetType: "approval_request",
      },
    ]);
    // The log holds no summary.
    expect(JSON.stringify(entries)).not.toContain("Remove the thing");
  });

  it("works for every role, because each role has approvals:read", async () => {
    const accountId = await makeAccount();
    for (const role of PERSON_ROLES) {
      const userId = `usr_${role}${"x".repeat(24 - role.length)}`;
      const id = await ask(accountId, { type: "person", id: userId });
      const result = await withdrawOwnApprovalAsPerson(db, personOf(accountId, userId, role), {
        approvalId: id,
      });
      expect(result, role).toEqual({ ok: true, status: "withdrawn", changed: true });
    }
  });

  it("is safe to call twice: the second call changes nothing and logs nothing", async () => {
    const accountId = await makeAccount();
    const userId = "usr_bbbbbbbbbbbbbbbbbbbbbbbb";
    const id = await ask(accountId, { type: "person", id: userId });
    const caller = personOf(accountId, userId);
    await withdrawOwnApprovalAsPerson(db, caller, { approvalId: id });
    const before = (await logOf(accountId)).length;
    const again = await withdrawOwnApprovalAsPerson(db, caller, { approvalId: id });
    expect(again).toEqual({ ok: true, status: "withdrawn", changed: false });
    expect((await logOf(accountId)).length).toBe(before);
  });

  it("gives the same answer for the request of another person, of a key, of another account and an unknown one", async () => {
    const accountId = await makeAccount();
    const otherAccount = await makeAccount();
    const mine = "usr_cccccccccccccccccccccccc";
    const byOther = await ask(accountId, { type: "person", id: "usr_dddddddddddddddddddddddd" });
    const byKey = await ask(accountId, { type: "key", id: mine });
    const elsewhere = await ask(otherAccount, { type: "person", id: mine });
    const answers = [];
    for (const approvalId of [byOther, byKey, elsewhere, `apr_${"z".repeat(24)}`, "not-an-id"]) {
      answers.push(
        await withdrawOwnApprovalAsPerson(db, personOf(accountId, mine), { approvalId }),
      );
    }
    for (const answer of answers) {
      expect(answer).toEqual({
        ok: false,
        error: {
          code: "approval_not_found",
          message: "No approval request of yours with this ID. Check the ID and try again.",
          field: "id",
        },
      });
    }
    for (const id of [byOther, byKey, elsewhere]) expect((await rowOf(id)).status).toBe("pending");
  });

  it("ends a request that a person approved and nobody used yet", async () => {
    const accountId = await makeAccount();
    const userId = "usr_eeeeeeeeeeeeeeeeeeeeeeee";
    const id = await ask(accountId, { type: "person", id: userId });
    const owner: PersonCaller = {
      kind: "person",
      accountId,
      userId: "usr_ffffffffffffffffffffffff",
      role: "owner",
    };
    await decideApprovalAs(db, owner, { approvalId: id, decision: "approve" });
    const result = await withdrawOwnApprovalAsPerson(db, personOf(accountId, userId), {
      approvalId: id,
    });
    expect(result).toEqual({ ok: true, status: "withdrawn", changed: true });
    expect((await rowOf(id)).status).toBe("withdrawn");
  });

  it("refuses a request that was rejected or used, and changes nothing", async () => {
    const accountId = await makeAccount();
    const userId = "usr_gggggggggggggggggggggggg";
    const owner: PersonCaller = {
      kind: "person",
      accountId,
      userId: "usr_hhhhhhhhhhhhhhhhhhhhhhhh",
      role: "owner",
    };
    const rejected = await ask(accountId, { type: "person", id: userId });
    await decideApprovalAs(db, owner, { approvalId: rejected, decision: "reject" });
    const used = await ask(accountId, { type: "person", id: userId });
    await decideApprovalAs(db, owner, { approvalId: used, decision: "approve" });
    const ran = await useApproval(db, {
      accountId,
      actor: { type: "person", id: userId },
      kind: "delete_data",
      subjectType: "thing",
      subjectId: (await rowOf(used)).subjectId,
    });
    expect(ran.ok).toBe(true);
    for (const [id, state] of [
      [rejected, "rejected"],
      [used, "used"],
    ] as const) {
      const result = await withdrawOwnApprovalAsPerson(db, personOf(accountId, userId), {
        approvalId: id,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "approval_already_decided", field: "id" },
      });
      expect(JSON.stringify(result)).toContain(`already ${state}`);
    }
    expect((await rowOf(rejected)).status).toBe("rejected");
    expect((await rowOf(used)).status).toBe("approved");
  });

  it("never approves, rejects or uses: the decision columns stay empty", async () => {
    const accountId = await makeAccount();
    const userId = "usr_iiiiiiiiiiiiiiiiiiiiiiii";
    const id = await ask(accountId, { type: "person", id: userId });
    await withdrawOwnApprovalAsPerson(db, personOf(accountId, userId), { approvalId: id });
    const row = await rowOf(id);
    expect(row.decidedAt).toBeNull();
    expect(row.decidedById).toBeNull();
    expect(row.usedAt).toBeNull();
  });

  it("frees the action, so the same action can be asked again", async () => {
    const accountId = await makeAccount();
    const userId = "usr_jjjjjjjjjjjjjjjjjjjjjjjj";
    const subjectId = `thing_${run}_again`;
    const first = await openApproval(db, {
      accountId,
      actor: { type: "person", id: userId },
      kind: "delete_data",
      subjectType: "thing",
      subjectId,
      summary: "Remove the thing.",
    });
    if (!first.ok) throw new Error("Setup failed.");
    await withdrawOwnApprovalAsPerson(db, personOf(accountId, userId), {
      approvalId: first.approvalId,
    });
    const second = await openApproval(db, {
      accountId,
      actor: { type: "person", id: userId },
      kind: "delete_data",
      subjectType: "thing",
      subjectId,
      summary: "Remove the thing.",
    });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.approvalId).not.toBe(first.approvalId);
  });

  it("refuses a caller that is not a person, and a person without approvals:read", async () => {
    const accountId = await makeAccount();
    const key = await makeKey(accountId);
    const id = await ask(accountId, { type: "key", id: key.keyId });
    const byKey = await withdrawOwnApprovalAsPerson(db, key, { approvalId: id });
    expect(byKey).toMatchObject({ ok: false, error: { code: "approval_not_found" } });
    const noScope = { ...personOf(accountId, "usr_kkkkkkkkkkkkkkkkkkkkkkkk"), scopes: [] };
    const none = await withdrawOwnApprovalAsPerson(db, noScope, { approvalId: id });
    expect(none).toMatchObject({ ok: false, error: { code: "missing_scope" } });
    expect((await rowOf(id)).status).toBe("pending");
  });

  it("does not let a person end the request of a key, and a key does not end the request of a person", async () => {
    const accountId = await makeAccount();
    const key = await makeKey(accountId);
    const userId = "usr_llllllllllllllllllllllll";
    const byPerson = await ask(accountId, { type: "person", id: userId });
    const byKey = await ask(accountId, { type: "key", id: key.keyId });
    const keyOnPerson = await withdrawApprovalAs(db, key, { approvalId: byPerson });
    expect(keyOnPerson).toMatchObject({ ok: false, error: { code: "approval_not_found" } });
    const personOnKey = await withdrawOwnApprovalAsPerson(db, personOf(accountId, userId), {
      approvalId: byKey,
    });
    expect(personOnKey).toMatchObject({ ok: false, error: { code: "approval_not_found" } });
    const personWithKeyId = await withdrawApprovalAs(db, personOf(accountId, userId), {
      approvalId: byPerson,
    });
    expect(personWithKeyId).toMatchObject({ ok: false, error: { code: "approval_not_found" } });
  });

  it("lets only one of two calls at the same moment change the request", async () => {
    const accountId = await makeAccount();
    const userId = "usr_mmmmmmmmmmmmmmmmmmmmmmmm";
    const id = await ask(accountId, { type: "person", id: userId });
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        withdrawOwnApprovalAsPerson(db, personOf(accountId, userId), { approvalId: id }),
      ),
    );
    const changed = results.filter((result) => result.ok && result.changed);
    expect(changed).toHaveLength(1);
    const logged = (await logOf(accountId)).filter(
      (entry) => entry.targetId === id && entry.action.startsWith("approval.withdrawn"),
    );
    expect(logged).toHaveLength(1);
  });
});
