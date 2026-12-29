import {
  accounts,
  activityLogEntries,
  approvalRequests,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
} from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { decideApprovalAs } from "./approvals.js";
import { deliverMessage } from "./deliver-message.js";
import {
  addDomainAs,
  type DomainIdentityClient,
  removeDomainAs,
  verifyDomainAs,
} from "./domain-setup.js";
import { sendTransactional } from "./send-transactional.js";
import { makeMemoryBodyStore } from "./test-support.js";

// A domain that was set up and then removed never sends again (D-099), not at the door and not in
// the queue job. Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const ses: DomainIdentityClient = {
  create: async () => ({ ok: true, identity: { state: "pending", dkimTokens: ["aaa111"] } }),
  get: async () => ({ ok: true, identity: { state: "verified", dkimTokens: ["aaa111"] } }),
  remove: async () => ({ ok: true }),
};

describe("a domain that was removed", () => {
  const { db, close } = createDb(connectionString);
  const run = Math.random().toString(36).slice(2, 10);
  let accountId = "";

  afterAll(async () => {
    if (accountId !== "") {
      await db.delete(messages).where(eq(messages.accountId, accountId));
      await db.delete(contacts).where(eq(contacts.accountId, accountId));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));
      await db.delete(approvalRequests).where(eq(approvalRequests.accountId, accountId));
      await db.delete(domains).where(eq(domains.accountId, accountId));
      await db.delete(accounts).where(eq(accounts.id, accountId));
    }
    await close();
  });

  it("can send while it is verified, and cannot send once removed, at the door and in the queue", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: "Example Removed Sender" })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountId = account.id;
    const caller: KeyCaller = {
      kind: "key",
      accountId,
      keyId: "key_exampledomain",
      scopes: ["domains:read", "domains:write"],
    };
    const name = `r-${run}.example.com`;
    const added = await addDomainAs(db, caller, { name }, ses);
    if (!added.ok) throw new Error("Setup failed.");
    const domainId = added.domain.id;
    const verified = await verifyDomainAs(db, caller, { domainId }, ses);
    expect(verified).toMatchObject({ ok: true, domain: { status: "verified" } });

    const bodies = makeMemoryBodyStore();
    const send = (to: string) =>
      sendTransactional(
        db,
        {
          accountId,
          actor: { type: "key", id: "key_exampledomain" },
          from: `hello@${name}`,
          to,
          subject: "Example",
          text: "Example body.",
        },
        { bodies },
      );

    // While it is verified, the email is accepted.
    const first = await send(`first-${run}@example.org`);
    expect(first).toMatchObject({ ok: true });
    if (!first.ok) return;

    // A message that is already queued when the domain is removed.
    const approvalAsk = await removeDomainAs(db, caller, { domainId }, ses);
    if (!approvalAsk.ok || approvalAsk.outcome !== "approval_pending")
      throw new Error("Setup failed.");
    // Until a person approves, the domain still sends.
    expect(await send(`second-${run}@example.org`)).toMatchObject({ ok: true });
    await decideApprovalAs(
      db,
      { kind: "person", accountId, userId: "usr_exampleuser", role: "owner" },
      { approvalId: approvalAsk.approvalId, decision: "approve" },
    );
    const removed = await removeDomainAs(db, caller, { domainId }, ses);
    expect(removed).toMatchObject({ ok: true, outcome: "removed" });

    // The door refuses a new email from the removed domain, and saves nothing.
    const before = (await db.select().from(messages).where(eq(messages.accountId, accountId)))
      .length;
    expect(await send(`third-${run}@example.org`)).toMatchObject({
      ok: false,
      error: { code: "sender_domain_not_verified" },
    });
    expect((await db.select().from(messages).where(eq(messages.accountId, accountId))).length).toBe(
      before,
    );

    // The queue job fails the message that was queued before the removal, and calls nothing.
    const sent: string[] = [];
    const result = await deliverMessage(
      db,
      {
        now: () => new Date("2026-12-22T12:00:00.000Z"),
        loadBody: async () => ({ text: "Example body." }),
        takeSlot: async () => ({ allowed: true }),
        send: async (input) => {
          sent.push(input.messageId);
          return { ok: true, sesMessageId: "ses-example" };
        },
      },
      { pausedRetryAfterMs: 60_000, sesRetryAfterMs: 5_000 },
      { accountId, messageId: first.messageId },
    );
    expect(result).toEqual({ outcome: "failed", code: "sender_domain_not_verified" });
    expect(sent).toEqual([]);
    const rows = await db
      .select({ id: domains.id })
      .from(domains)
      .where(inArray(domains.accountId, [accountId]));
    expect(rows).toHaveLength(1);
  });
});
