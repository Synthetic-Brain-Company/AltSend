import { accounts, activityLogEntries, createDb, domains, eq, senderIdentities } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getSenderAs } from "./list-senders.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const MESSAGE = "This API key cannot read domains. Use a key with the domains:read scope.";
const NOT_FOUND = {
  code: "sender_not_found",
  message: "No sender with this ID. Check the ID and try again.",
  field: "id",
};

describe("getSenderAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const tag = Math.random().toString(36).slice(2, 10);
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Sender ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  async function addSender(accountId: string, fromName = "Example Team") {
    const [domain] = await db
      .insert(domains)
      .values({ accountId, name: `site${++counter}-${tag}.example.com`, status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const email = `hello@${domain.name}`;
    const [sender] = await db
      .insert(senderIdentities)
      .values({ accountId, domainId: domain.id, fromEmail: email, fromName })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    return { id: sender.id, domainId: domain.id, email, createdAt: sender.createdAt };
  }

  const caller = (
    accountId: string,
    scopes: KeyCaller["scopes"] = ["domains:read"],
  ): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives the sender with its domain, address, name and time, and nothing else", async () => {
    const account = await makeAccount();
    const sender = await addSender(account, "Example Billing");
    expect(await getSenderAs(db, caller(account), { senderId: sender.id })).toEqual({
      ok: true,
      sender: {
        id: sender.id,
        domainId: sender.domainId,
        fromEmail: sender.email,
        fromName: "Example Billing",
        createdAt: sender.createdAt,
      },
    });
  });

  it("gives the sender that was asked for, not another sender of the account", async () => {
    const account = await makeAccount();
    const one = await addSender(account);
    const two = await addSender(account);
    const result = await getSenderAs(db, caller(account), { senderId: two.id });
    expect(result.ok && result.sender.id).toBe(two.id);
    expect(result.ok && result.sender.fromEmail).toBe(two.email);
    expect(result.ok && result.sender.fromEmail).not.toBe(one.email);
  });

  it("answers sender_not_found for a sender of another account, the same as for one that does not exist", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const theirSender = await addSender(theirs);
    const foreign = await getSenderAs(db, caller(mine), { senderId: theirSender.id });
    const missing = await getSenderAs(db, caller(mine), { senderId: `snd_${"A".repeat(24)}` });
    expect(foreign).toEqual({ ok: false, error: NOT_FOUND });
    expect(missing).toEqual(foreign);
    expect(JSON.stringify(foreign)).not.toContain(theirSender.email);
  });

  it("answers sender_not_found for an ID of the wrong shape, without an error from the database", async () => {
    const account = await makeAccount();
    expect(await getSenderAs(db, caller(account), { senderId: "nonsense" })).toEqual({
      ok: false,
      error: NOT_FOUND,
    });
  });

  it("refuses a key without the domains:read scope, and reads nothing", async () => {
    const account = await makeAccount();
    const sender = await addSender(account);
    for (const scopes of [
      ["emails:read"],
      ["contacts:read"],
      ["keys:read"],
      [],
    ] as KeyCaller["scopes"][]) {
      expect(await getSenderAs(db, caller(account, scopes), { senderId: sender.id })).toEqual({
        ok: false,
        error: { code: "missing_scope", message: MESSAGE },
      });
    }
  });

  it("checks the scope before it looks for the sender", async () => {
    const account = await makeAccount();
    const result = await getSenderAs(db, caller(account, []), { senderId: "nonsense" });
    expect(result).toMatchObject({ ok: false, error: { code: "missing_scope" } });
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    const sender = await addSender(account);
    await getSenderAs(db, caller(account), { senderId: sender.id });
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
