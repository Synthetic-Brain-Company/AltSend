import {
  accounts,
  activityLogEntries,
  apiKeys,
  approvalRequests,
  broadcasts,
  createDb,
  domains,
  eq,
  inArray,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import { type ApiKeyScope, authenticateApiKey, createApiKey, type KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import type { PersonCaller } from "./person-caller.js";
import { createSenderAs, deleteSenderAs, renameSenderAs } from "./sender-control.js";

// Sender control (D-113). Needs a migrated Postgres. Run `pnpm db:migrate:local`, then
// `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const WRITE: ApiKeyScope[] = ["domains:write", "domains:read"];
const OLD_ID = "snd_abcdefghijklmnopqrstuvwx";

describe("sender control (D-113)", () => {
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
      .values({ name: `Example Sender Control ${run} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `sc${counter}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const key = await makeKey(account.id, options.scopes ?? WRITE, options.controls);
    return { accountId: account.id, domain, key };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const person = (accountId: string): PersonCaller => ({
    kind: "person",
    accountId,
    userId: "usr_exampleuser",
    role: "owner",
  });
  const address = (s: Setup, local = `hello${++counter}`) => `${local}@${s.domain.name}`;

  async function makeSender(s: Setup, fromName = "Example Team") {
    const made = await createSenderAs(db, s.key, {
      domainId: s.domain.id,
      fromEmail: address(s),
      fromName,
    });
    if (!made.ok) throw new Error(`Setup failed: ${made.error.code}`);
    return made.sender;
  }
  async function makeBroadcast(
    s: Setup,
    senderId: string,
    status: "draft" | "discarded" | "sending" | "sent" = "draft",
  ) {
    const [row] = await db
      .insert(broadcasts)
      .values({
        accountId: s.accountId,
        name: "December news",
        senderId,
        subject: "News",
        bodyText: "Hello.",
        status,
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }
  async function openSendApproval(
    s: Setup,
    broadcastId: string,
    state: "pending" | "approved" | "approved_used" | "rejected" = "pending",
  ) {
    const [row] = await db
      .insert(approvalRequests)
      .values({
        accountId: s.accountId,
        kind: "broadcast_send",
        status: state === "approved_used" ? "approved" : state,
        subjectType: "broadcast",
        subjectId: `${broadcastId}.r1`,
        summary: "Send the broadcast.",
        requestedByType: "key",
        requestedById: s.key.keyId,
        ...(state === "approved" || state === "approved_used" ? { decidedAt: new Date() } : {}),
        ...(state === "approved_used" ? { usedAt: new Date() } : {}),
      })
      .returning();
    if (!row) throw new Error("Setup failed.");
    return row;
  }
  async function approve(s: Setup, approvalId: string, decision: "approve" | "reject" = "approve") {
    const result = await decideApprovalAs(db, person(s.accountId), { approvalId, decision });
    if (!result.ok) throw new Error("Setup failed.");
  }
  const rowsOf = (accountId: string) =>
    db.select().from(senderIdentities).where(eq(senderIdentities.accountId, accountId));
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
  const senderActions = async (accountId: string) =>
    (await logOf(accountId))
      .map((e) => e.action)
      .filter((a) => a.startsWith("sender."))
      .sort();
  const wrap = <T extends object>(target: T, replace: Record<string, unknown>): T =>
    new Proxy(target, {
      get(t, prop) {
        if (typeof prop === "string" && prop in replace) return replace[prop];
        const value = Reflect.get(t, prop);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });

  afterAll(async () => {
    await db.delete(approvalRequests).where(inArray(approvalRequests.accountId, accountIds));
    await db.delete(broadcasts).where(inArray(broadcasts.accountId, accountIds));
    await db.delete(senderIdentities).where(inArray(senderIdentities.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(apiKeys).where(inArray(apiKeys.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  describe("createSenderAs", () => {
    it("makes a sender and shows it as a read of a sender, with the address in lower case", async () => {
      const s = await setup();
      const email = address(s, "Hello");
      const result = await createSenderAs(db, s.key, {
        domainId: s.domain.id,
        fromEmail: email.toUpperCase(),
        fromName: "  Example Team  ",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.created).toBe(true);
      expect(result.sender).toMatchObject({
        domainId: s.domain.id,
        fromEmail: email.toLowerCase(),
        fromName: "Example Team",
      });
      expect(result.sender.id).toMatch(/^snd_[0-9A-Za-z]{24}$/);
      expect(result.sender.createdAt).toBeInstanceOf(Date);
      expect(await rowsOf(s.accountId)).toHaveLength(1);
    });

    it("logs the sender by the key, with the ID only", async () => {
      const s = await setup();
      const sender = await makeSender(s);
      const entries = (await logOf(s.accountId)).filter((e) => e.action === "sender.created");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetType: "sender_identity",
        targetId: sender.id,
      });
      const text = JSON.stringify(await logOf(s.accountId));
      expect(text).not.toContain("@");
      expect(text).not.toContain("Example Team");
    });

    it("is safe to repeat: the same address and name gives the same sender", async () => {
      const s = await setup();
      const email = address(s);
      const input = { domainId: s.domain.id, fromEmail: email, fromName: "Example Team" };
      const first = await createSenderAs(db, s.key, input);
      const second = await createSenderAs(db, s.key, { ...input, fromEmail: email.toUpperCase() });
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(second.created).toBe(false);
      expect(second.sender.id).toBe(first.sender.id);
      expect(await rowsOf(s.accountId)).toHaveLength(1);
      expect(await senderActions(s.accountId)).toEqual(["sender.created"]);
    });

    it("refuses the same address with another name, and keeps the first name", async () => {
      const s = await setup();
      const email = address(s);
      await createSenderAs(db, s.key, {
        domainId: s.domain.id,
        fromEmail: email,
        fromName: "Example Team",
      });
      const again = await createSenderAs(db, s.key, {
        domainId: s.domain.id,
        fromEmail: email,
        fromName: "Another Name",
      });
      expect(!again.ok && again.error.code).toBe("sender_exists");
      const [row] = await rowsOf(s.accountId);
      expect(row?.fromName).toBe("Example Team");
    });

    it("allows a domain that is not verified yet, because setup can wait for DNS", async () => {
      const s = await setup();
      const [pending] = await db
        .insert(domains)
        .values({
          accountId: s.accountId,
          name: `wait-${run}${counter}.example.com`,
          status: "pending",
        })
        .returning();
      const result = await createSenderAs(db, s.key, {
        domainId: pending?.id ?? "",
        fromEmail: `hi@${pending?.name}`,
        fromName: "Example Team",
      });
      expect(result.ok).toBe(true);
    });

    it("refuses an address that is not on the domain, and a free mailbox", async () => {
      const s = await setup();
      const offDomain = await createSenderAs(db, s.key, {
        domainId: s.domain.id,
        fromEmail: `hello@other-${run}.example.com`,
        fromName: "Example Team",
      });
      expect(!offDomain.ok && offDomain.error).toMatchObject({
        code: "sender_not_on_domain",
        field: "fromEmail",
      });
      const [free] = await db
        .insert(domains)
        .values({ accountId: s.accountId, name: "gmail.com", status: "pending" })
        .returning();
      const freeResult = await createSenderAs(db, s.key, {
        domainId: free?.id ?? "",
        fromEmail: "someone@gmail.com",
        fromName: "Example Team",
      });
      expect(!freeResult.ok && freeResult.error.code).toBe("sender_domain_not_allowed");
      expect(await rowsOf(s.accountId)).toHaveLength(0);
    });

    it("gives the same answer for a domain of another account, a missing one and a bad ID", async () => {
      const s = await setup();
      const other = await setup();
      for (const domainId of [other.domain.id, `dom_${"z".repeat(24)}`, "nope"]) {
        const result = await createSenderAs(db, s.key, {
          domainId,
          fromEmail: address(s),
          fromName: "Example Team",
        });
        expect(!result.ok && result.error).toMatchObject({
          code: "sender_domain_not_found",
          field: "domainId",
        });
      }
      expect(await rowsOf(other.accountId)).toHaveLength(0);
    });

    it.each([
      ["an empty name", ""],
      ["a name that is too long", "a".repeat(101)],
      ["a name with a line break", "Example\nTeam"],
      ["a name that changes the text direction", "Example \u202eTeam"],
      ["a name with @", "help@example.com"],
      ["a name with <", "Support <help>"],
    ])("refuses %s", async (_name, fromName) => {
      const s = await setup();
      const result = await createSenderAs(db, s.key, {
        domainId: s.domain.id,
        fromEmail: address(s),
        fromName,
      });
      expect(!result.ok && result.error).toMatchObject({
        code: "invalid_from_name",
        field: "fromName",
      });
      expect(await rowsOf(s.accountId)).toHaveLength(0);
    });

    it("refuses an address that is not valid", async () => {
      const s = await setup();
      const result = await createSenderAs(db, s.key, {
        domainId: s.domain.id,
        fromEmail: "not an address",
        fromName: "Example Team",
      });
      expect(!result.ok && result.error.code).toBe("invalid_email");
    });

    it("needs the domains:write scope, and stops a key at its daily limit", async () => {
      const reader = await setup({ scopes: ["domains:read"] });
      const denied = await createSenderAs(db, reader.key, {
        domainId: reader.domain.id,
        fromEmail: address(reader),
        fromName: "Example Team",
      });
      expect(!denied.ok && denied.error).toEqual({
        code: "missing_scope",
        message: "This API key cannot change senders. Use a key with the domains:write scope.",
      });
      expect(await rowsOf(reader.accountId)).toHaveLength(0);
      const limited = await setup({ controls: { dailyWriteLimit: 1 } });
      await makeSender(limited);
      const second = await createSenderAs(db, limited.key, {
        domainId: limited.domain.id,
        fromEmail: address(limited),
        fromName: "Example Team",
      });
      expect(!second.ok && second.error.code).toBe("key_limit_reached");
    });
  });

  describe("renameSenderAs", () => {
    it("changes the name, keeps the address, and logs it by the key", async () => {
      const s = await setup();
      const sender = await makeSender(s);
      const result = await renameSenderAs(db, s.key, {
        senderId: sender.id,
        fromName: "  New Name  ",
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.changed).toBe(true);
      expect(result.sender).toMatchObject({
        id: sender.id,
        fromName: "New Name",
        fromEmail: sender.fromEmail,
      });
      const entries = (await logOf(s.accountId)).filter((e) => e.action === "sender.renamed");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorType: "key",
        actorId: s.key.keyId,
        targetId: sender.id,
      });
      expect(JSON.stringify(entries)).not.toContain("New Name");
    });

    it("writes nothing when the name is the same", async () => {
      const s = await setup();
      const sender = await makeSender(s, "Example Team");
      const result = await renameSenderAs(db, s.key, {
        senderId: sender.id,
        fromName: " Example Team ",
      });
      expect(result.ok && result.changed).toBe(false);
      expect(await senderActions(s.accountId)).toEqual(["sender.created"]);
    });

    it.each([
      ["an empty name", ""],
      ["a name that is too long", "a".repeat(101)],
      ["a name with a line break", "Example\nTeam"],
      ["a name that changes the text direction", "Example \u202eTeam"],
      ["a name with @", "help@example.com"],
    ])("refuses %s and keeps the old name", async (_name, fromName) => {
      const s = await setup();
      const sender = await makeSender(s);
      const result = await renameSenderAs(db, s.key, { senderId: sender.id, fromName });
      expect(!result.ok && result.error).toMatchObject({
        code: "invalid_from_name",
        field: "fromName",
      });
      const [row] = await rowsOf(s.accountId);
      expect(row?.fromName).toBe("Example Team");
    });

    it("gives the same answer for a bad ID, a missing one and a sender of another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeSender(other);
      for (const senderId of ["nope", OLD_ID, theirs.id]) {
        const result = await renameSenderAs(db, s.key, { senderId, fromName: "New Name" });
        expect(!result.ok && result.error).toMatchObject({
          code: "sender_not_found",
          field: "id",
        });
      }
      const [row] = await rowsOf(other.accountId);
      expect(row?.fromName).toBe("Example Team");
    });

    it("needs the domains:write scope, and stops a key at its daily limit", async () => {
      const reader = await setup({ scopes: ["domains:read"] });
      const result = await renameSenderAs(db, reader.key, { senderId: OLD_ID, fromName: "X" });
      expect(!result.ok && result.error.code).toBe("missing_scope");
      const limited = await setup({ controls: { dailyWriteLimit: 1 } });
      const sender = await makeSender(limited);
      const second = await renameSenderAs(db, limited.key, {
        senderId: sender.id,
        fromName: "New Name",
      });
      expect(!second.ok && second.error.code).toBe("key_limit_reached");
    });

    describe("while a person has not decided on a send", () => {
      it.each(["pending", "approved"] as const)(
        "refuses the rename when a draft of this sender has a request that is %s",
        async (state) => {
          const s = await setup();
          const sender = await makeSender(s);
          const draft = await makeBroadcast(s, sender.id);
          await openSendApproval(s, draft.id, state);
          const result = await renameSenderAs(db, s.key, {
            senderId: sender.id,
            fromName: "New Name",
          });
          expect(!result.ok && result.error).toMatchObject({ code: "sender_in_use", field: "id" });
          const [row] = await rowsOf(s.accountId);
          expect(row?.fromName).toBe("Example Team");
        },
      );

      it.each(["approved_used", "rejected"] as const)(
        "allows the rename when the request is %s",
        async (state) => {
          const s = await setup();
          const sender = await makeSender(s);
          const draft = await makeBroadcast(s, sender.id);
          await openSendApproval(s, draft.id, state);
          const result = await renameSenderAs(db, s.key, {
            senderId: sender.id,
            fromName: "New Name",
          });
          expect(result.ok && result.changed).toBe(true);
        },
      );

      it("allows the rename when the draft has no request, or the broadcast is not a draft", async () => {
        const s = await setup();
        const sender = await makeSender(s);
        await makeBroadcast(s, sender.id, "draft");
        const sending = await makeBroadcast(s, sender.id, "sending");
        await openSendApproval(s, sending.id, "approved");
        const result = await renameSenderAs(db, s.key, {
          senderId: sender.id,
          fromName: "New Name",
        });
        expect(result.ok && result.changed).toBe(true);
      });

      it("allows the rename when the waiting request is for a broadcast of another sender", async () => {
        const s = await setup();
        const sender = await makeSender(s);
        const another = await makeSender(s, "Another Team");
        const draft = await makeBroadcast(s, another.id);
        await openSendApproval(s, draft.id, "pending");
        const result = await renameSenderAs(db, s.key, {
          senderId: sender.id,
          fromName: "New Name",
        });
        expect(result.ok && result.changed).toBe(true);
      });

      it("looks again inside the transaction: a request that comes in at that moment still stops it", async () => {
        const s = await setup();
        const sender = await makeSender(s);
        const draft = await makeBroadcast(s, sender.id);
        const racing = wrap(db, {
          transaction: async (fn: Parameters<typeof db.transaction>[0]) => {
            await openSendApproval(s, draft.id, "pending");
            return db.transaction(fn);
          },
        });
        const result = await renameSenderAs(racing, s.key, {
          senderId: sender.id,
          fromName: "New Name",
        });
        expect(!result.ok && result.error.code).toBe("sender_in_use");
        const [row] = await rowsOf(s.accountId);
        expect(row?.fromName).toBe("Example Team");
        expect(await senderActions(s.accountId)).toEqual(["sender.created"]);
      });
    });
  });

  describe("deleteSenderAs", () => {
    it("asks a person first, and removes nothing", async () => {
      const s = await setup();
      const sender = await makeSender(s, "Example Team");
      const result = await deleteSenderAs(db, s.key, { senderId: sender.id });
      expect(result).toMatchObject({
        ok: true,
        outcome: "approval_pending",
        senderId: sender.id,
      });
      expect(await rowsOf(s.accountId)).toHaveLength(1);
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.accountId, s.accountId));
      expect(request).toMatchObject({
        kind: "delete_data",
        subjectType: "sender",
        subjectId: sender.id,
        status: "pending",
        requestedByType: "key",
      });
      expect(request?.summary).toBe(
        `Remove the sender "Example Team" on the domain ${s.domain.name}. Emails already sent are not changed.`,
      );
      expect(request?.summary).not.toContain("@");
      expect(await senderActions(s.accountId)).toEqual(["sender.created"]);
    });

    it("gives the same request when it is asked again", async () => {
      const s = await setup();
      const sender = await makeSender(s);
      const first = await deleteSenderAs(db, s.key, { senderId: sender.id });
      const second = await deleteSenderAs(db, s.key, { senderId: sender.id });
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(first.outcome === "approval_pending" && second.outcome === "approval_pending").toBe(
        true,
      );
      if (first.outcome !== "approval_pending" || second.outcome !== "approval_pending") return;
      expect(second.approvalId).toBe(first.approvalId);
    });

    it("removes the sender once after a person approved, and logs it", async () => {
      const s = await setup();
      const sender = await makeSender(s);
      const asked = await deleteSenderAs(db, s.key, { senderId: sender.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const done = await deleteSenderAs(db, s.key, { senderId: sender.id });
      expect(done).toEqual({ ok: true, outcome: "deleted", senderId: sender.id });
      expect(await rowsOf(s.accountId)).toHaveLength(0);
      const entries = (await logOf(s.accountId)).filter((e) => e.action === "sender.deleted");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ actorType: "key", targetId: sender.id });
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(request?.usedAt).toBeInstanceOf(Date);
      // The approval is used. The same call again finds no sender.
      const again = await deleteSenderAs(db, s.key, { senderId: sender.id });
      expect(!again.ok && again.error.code).toBe("sender_not_found");
    });

    it("does not remove the sender when the request was rejected, and asks again", async () => {
      const s = await setup();
      const sender = await makeSender(s);
      const asked = await deleteSenderAs(db, s.key, { senderId: sender.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId, "reject");
      const next = await deleteSenderAs(db, s.key, { senderId: sender.id });
      expect(next).toMatchObject({ ok: true, outcome: "approval_pending" });
      expect(await rowsOf(s.accountId)).toHaveLength(1);
    });

    it("keeps a sender that a broadcast points at, and does not ask a person", async () => {
      const s = await setup();
      for (const status of ["draft", "discarded", "sending", "sent"] as const) {
        const sender = await makeSender(s);
        await makeBroadcast(s, sender.id, status);
        const result = await deleteSenderAs(db, s.key, { senderId: sender.id });
        expect(!result.ok && result.error).toMatchObject({ code: "sender_in_use", field: "id" });
      }
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("keeps the sender and gives the approval back when a broadcast was made after the ask", async () => {
      const s = await setup();
      const sender = await makeSender(s);
      const asked = await deleteSenderAs(db, s.key, { senderId: sender.id });
      if (!asked.ok || asked.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(s, asked.approvalId);
      const racing = wrap(db, {
        transaction: async (fn: Parameters<typeof db.transaction>[0]) => {
          await makeBroadcast(s, sender.id);
          return db.transaction(fn);
        },
      });
      const result = await deleteSenderAs(racing, s.key, { senderId: sender.id });
      expect(!result.ok && result.error.code).toBe("sender_in_use");
      expect(await rowsOf(s.accountId)).toHaveLength(1);
      const [request] = await db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, asked.approvalId));
      expect(request?.usedAt).toBeNull();
    });

    it("answers not found for a bad ID, a missing one and a sender of another account", async () => {
      const s = await setup();
      const other = await setup();
      const theirs = await makeSender(other);
      for (const senderId of ["nope", OLD_ID, theirs.id]) {
        const result = await deleteSenderAs(db, s.key, { senderId });
        expect(!result.ok && result.error.code).toBe("sender_not_found");
      }
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
      expect(await rowsOf(other.accountId)).toHaveLength(1);
    });

    it("cannot use an approval of another account", async () => {
      const s = await setup();
      const other = await setup();
      const sender = await makeSender(s);
      const theirs = await makeSender(other);
      const theirAsk = await deleteSenderAs(db, other.key, { senderId: theirs.id });
      if (!theirAsk.ok || theirAsk.outcome !== "approval_pending") throw new Error("Setup failed.");
      await approve(other, theirAsk.approvalId);
      const result = await deleteSenderAs(db, s.key, { senderId: sender.id });
      expect(result).toMatchObject({ ok: true, outcome: "approval_pending" });
      expect(await rowsOf(s.accountId)).toHaveLength(1);
    });

    it("refuses a key in the mode blocked, without saving a request", async () => {
      const s = await setup({ controls: { approvalMode: "blocked" } });
      const sender = await makeSender(s);
      const result = await deleteSenderAs(db, s.key, { senderId: sender.id });
      expect(!result.ok && result.error.code).toBe("approval_required");
      expect(
        await db.select().from(approvalRequests).where(eq(approvalRequests.accountId, s.accountId)),
      ).toEqual([]);
    });

    it("needs the domains:write scope, and stops a key at its daily limit", async () => {
      const reader = await setup({ scopes: ["domains:read"] });
      const denied = await deleteSenderAs(db, reader.key, { senderId: OLD_ID });
      expect(!denied.ok && denied.error.code).toBe("missing_scope");
      const limited = await setup({ controls: { dailyWriteLimit: 1 } });
      const sender = await makeSender(limited);
      const second = await deleteSenderAs(db, limited.key, { senderId: sender.id });
      expect(!second.ok && second.error.code).toBe("key_limit_reached");
    });
  });
});
