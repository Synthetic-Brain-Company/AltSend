import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  senderIdentities,
  streamPauses,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emailCheckMail, passwordResetMail, sendSystemMail } from "./system-mail.js";
import { makeMemoryBodyStore } from "./test-support.js";

// System mail (D-152) against a real Postgres. Needs a migrated database: set DATABASE_URL.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

describe("system mail", () => {
  const { db, close } = createDb(connectionString);
  const bodies = makeMemoryBodyStore();
  const accountIds: string[] = [];
  let system = "";
  let counter = 0;
  const recipient = () => `person${++counter}-sys@example.org`;
  const config = () => ({ accountId: system, from: "no-reply@system.example.com" });
  const words = { subject: "Reset your password", text: "Open https://app.example.test/x" };

  beforeAll(async () => {
    const [row] = await db.insert(accounts).values({ name: "Example System" }).returning();
    system = row?.id ?? "";
    accountIds.push(system);
    await db
      .insert(domains)
      .values({ accountId: system, name: "system.example.com", status: "verified" });
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("saves one queued transactional message in the system account", async () => {
    const to = recipient();
    const result = await sendSystemMail(db, config(), { to, ...words }, { bodies });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
    expect(message).toMatchObject({
      accountId: system,
      stream: "transactional",
      status: "queued",
      fromAddress: "no-reply@system.example.com",
      subject: "Reset your password",
    });
    const [contact] = await db.select().from(contacts).where(eq(contacts.accountId, system));
    expect(contact?.subscriptionStatus).toBe("never_subscribed");
  });

  it("names the system as the actor, and the log holds no address", async () => {
    const to = recipient();
    const result = await sendSystemMail(db, config(), { to, ...words }, { bodies });
    if (!result.ok) throw new Error("Send should work.");
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, result.messageId));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorType: "system", action: "message.queued" });
    expect(JSON.stringify(entries)).not.toContain(to);
    expect(JSON.stringify(entries)).not.toContain("example.org");
  });

  it("is not held by a paused marketing stream", async () => {
    const [other] = await db.insert(accounts).values({ name: "Example System Paused" }).returning();
    const id = other?.id ?? "";
    accountIds.push(id);
    await db
      .insert(domains)
      .values({ accountId: id, name: "paused.example.com", status: "verified" });
    await db
      .insert(streamPauses)
      .values({ accountId: id, stream: "marketing", reason: "bounce_rate" });
    const result = await sendSystemMail(
      db,
      { accountId: id, from: "no-reply@paused.example.com" },
      { to: recipient(), ...words },
      { bodies },
    );
    expect(result.ok).toBe(true);
  });

  it("is stopped by a paused transactional stream, like any transactional send", async () => {
    const [other] = await db
      .insert(accounts)
      .values({ name: "Example System Stopped" })
      .returning();
    const id = other?.id ?? "";
    accountIds.push(id);
    await db
      .insert(domains)
      .values({ accountId: id, name: "stopped.example.com", status: "verified" });
    await db
      .insert(streamPauses)
      .values({ accountId: id, stream: "transactional", reason: "complaint_rate" });
    const result = await sendSystemMail(
      db,
      { accountId: id, from: "no-reply@stopped.example.com" },
      { to: recipient(), ...words },
      { bodies },
    );
    expect(result.ok).toBe(false);
  });

  it("is stopped for a suppressed address, and saves nothing", async () => {
    const to = recipient();
    await db
      .insert(contacts)
      .values({ accountId: system, email: to, subscriptionStatus: "never_subscribed" });
    await db.insert(suppressions).values({ accountId: system, email: to, reason: "bounce" });
    const before = (await db.select().from(messages).where(eq(messages.accountId, system))).length;
    const result = await sendSystemMail(db, config(), { to, ...words }, { bodies });
    expect(result.ok).toBe(false);
    const after = (await db.select().from(messages).where(eq(messages.accountId, system))).length;
    expect(after).toBe(before);
  });

  it("is stopped when the domain is not verified", async () => {
    const result = await sendSystemMail(
      db,
      { accountId: system, from: "no-reply@unknown.example.com" },
      { to: recipient(), ...words },
      { bodies },
    );
    expect(result.ok).toBe(false);
  });
});

describe("the words of system mail", () => {
  const link = "https://api.example.test/auth/reset-password/abc?callbackURL=x";

  it("put the link in the text and nowhere else, and hold no name or address", () => {
    for (const mail of [passwordResetMail(link), emailCheckMail(link)]) {
      expect(mail.text.split(link).length).toBe(2);
      expect(mail.subject).not.toContain("http");
      expect(mail.text.toLowerCase()).not.toContain("<script");
    }
  });

  it("tell a person who did not ask to ignore the email", () => {
    expect(passwordResetMail(link).text).toContain("ignore this email");
    expect(emailCheckMail(link).text).toContain("ignore this email");
  });

  it("say one hour, as the links work for one hour", () => {
    expect(passwordResetMail(link).text).toContain("one hour");
    expect(emailCheckMail(link).text).toContain("one hour");
  });
});
