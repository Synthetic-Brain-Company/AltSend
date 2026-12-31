import {
  accounts,
  activityLogEntries,
  and,
  contacts,
  createDb,
  domains,
  emailEvents,
  eq,
  messages,
  suppressions,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordEmailEvent } from "./record-email-event.js";
import { sendTransactional } from "./send-transactional.js";
import type { SoftBounceRule } from "./soft-bounce-rule.js";
import { makeMemoryBodyStore } from "./test-support.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const DAY = 24 * 60 * 60 * 1000;
const RULE: SoftBounceRule = { limit: 3, windowMs: 7 * DAY };
const START = new Date("2026-12-10T06:00:00Z").getTime();
const at = (days: number) => new Date(START + days * DAY);

// The soft-bounce rule (D-135).
describe("recordEmailEvent with the soft-bounce rule", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let a = "";
  let b = "";
  let counter = 0;

  beforeAll(async () => {
    const rows = await db
      .insert(accounts)
      .values([{ name: "Example Soft A" }, { name: "Example Soft B" }])
      .returning();
    for (const row of rows) accountIds.push(row.id);
    a = accountIds[0] ?? "";
    b = accountIds[1] ?? "";
    await db.insert(domains).values([
      { accountId: a, name: "verified.example.com", status: "verified" },
      { accountId: b, name: "verified.example.com", status: "verified" },
    ]);
  });

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(emailEvents).where(eq(emailEvents.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  const newAddress = () => `soft${++counter}@example.org`;

  // One more email to this address. A second email to the same address is the same contact.
  async function makeMessage(address: string, accountId = a) {
    const sent = await sendTransactional(
      db,
      {
        accountId,
        actor: { type: "system" },
        from: "hello@verified.example.com",
        to: address,
        subject: "Example subject",
        text: "Example body.",
      },
      { bodies: makeMemoryBodyStore() },
    );
    if (!sent.ok) throw new Error("Setup failed.");
    return sent.messageId;
  }

  const record = (
    messageId: string,
    type: "delivered" | "hard_bounce" | "soft_bounce",
    when: Date,
    options: { rule?: SoftBounceRule | null; accountId?: string; key?: string } = {},
  ) =>
    recordEmailEvent(db, {
      accountId: options.accountId ?? a,
      messageId,
      type,
      sourceEventId: options.key ?? `soft-key-${++counter}`,
      occurredAt: when,
      ...(options.rule === undefined ? {} : { softBounceRule: options.rule }),
    });

  const entries = (accountId: string, address: string) =>
    db
      .select()
      .from(suppressions)
      .where(and(eq(suppressions.accountId, accountId), eq(suppressions.email, address)));

  // Soft-bounces `count` different emails to the address, one a day, and gives the address.
  async function bounce(address: string, count: number, rule: SoftBounceRule | null = RULE) {
    for (let day = 0; day < count; day++) {
      const id = await makeMessage(address);
      await record(id, "soft_bounce", at(day), { rule });
    }
  }

  it("blocks marketing mail after the limit, and writes one log entry", async () => {
    const address = newAddress();
    await bounce(address, 2);
    expect(await entries(a, address)).toEqual([]);
    const last = await makeMessage(address);
    await record(last, "soft_bounce", at(2), { rule: RULE });
    const rows = await entries(a, address);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "soft_bounce", scope: "marketing" });
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, rows[0]?.id ?? ""));
    expect(log.map((entry) => entry.action)).toEqual(["address.suppressed"]);
    expect(log[0]).toMatchObject({ actorType: "system", actorId: null });
  });

  it("never blocks transactional mail: the block is for marketing only", async () => {
    const address = newAddress();
    await bounce(address, 3);
    expect((await entries(a, address))[0]?.scope).toBe("marketing");
    // A transactional send to the same address still works.
    const again = await sendTransactional(
      db,
      {
        accountId: a,
        actor: { type: "system" },
        from: "hello@verified.example.com",
        to: address,
        subject: "Example subject",
        text: "Example body.",
      },
      { bodies: makeMemoryBodyStore() },
    );
    expect(again.ok).toBe(true);
  });

  it("does nothing when the rule is off, null or missing", async () => {
    const address = newAddress();
    for (const rule of [null, undefined]) {
      for (let day = 0; day < 5; day++) {
        const id = await makeMessage(address);
        await record(id, "soft_bounce", at(day), rule === undefined ? {} : { rule });
      }
    }
    expect(await entries(a, address)).toEqual([]);
  });

  it("does not block the contact's status: a soft bounce only blocks marketing sends", async () => {
    const address = newAddress();
    await bounce(address, 3);
    const [contact] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.accountId, a), eq(contacts.email, address)));
    expect(contact?.subscriptionStatus).toBe("never_subscribed");
  });

  it("counts different emails, so one email's soft bounces repeated do not count", async () => {
    const address = newAddress();
    const id = await makeMessage(address);
    for (let day = 0; day < 5; day++) await record(id, "soft_bounce", at(day), { rule: RULE });
    expect(await entries(a, address)).toEqual([]);
  });

  it("counts a repeat of the same event once, and still blocks on the repeat", async () => {
    const address = newAddress();
    await bounce(address, 2);
    const id = await makeMessage(address);
    const first = await record(id, "soft_bounce", at(2), { rule: RULE, key: "same-key-1" });
    const second = await record(id, "soft_bounce", at(2), { rule: RULE, key: "same-key-1" });
    expect(first).toMatchObject({ ok: true, duplicate: false });
    expect(second).toMatchObject({ ok: true, duplicate: true });
    const rows = await entries(a, address);
    expect(rows).toHaveLength(1);
    const log = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.targetId, rows[0]?.id ?? ""));
    expect(log).toHaveLength(1);
  });

  it("repairs a block that an earlier try did not finish", async () => {
    const address = newAddress();
    await bounce(address, 2);
    const id = await makeMessage(address);
    // The first try saved the event but the rule was not run (for example, the setting was off).
    await record(id, "soft_bounce", at(2), { key: "half-done" });
    expect(await entries(a, address)).toEqual([]);
    await record(id, "soft_bounce", at(2), { rule: RULE, key: "half-done" });
    expect(await entries(a, address)).toHaveLength(1);
  });

  it("does not count soft bounces that are older than the window", async () => {
    const address = newAddress();
    await bounce(address, 2);
    const id = await makeMessage(address);
    // 30 days later: the first two are out of the 7-day window.
    await record(id, "soft_bounce", at(30), { rule: RULE });
    expect(await entries(a, address)).toEqual([]);
  });

  it("counts a soft bounce that is exactly one window old", async () => {
    const address = newAddress();
    const rule: SoftBounceRule = { limit: 2, windowMs: 7 * DAY };
    const first = await makeMessage(address);
    const second = await makeMessage(address);
    await record(first, "soft_bounce", at(0), { rule });
    await record(second, "soft_bounce", at(7), { rule });
    expect(await entries(a, address)).toHaveLength(1);
  });

  it("does not count a soft bounce that is one second past the window", async () => {
    const address = newAddress();
    const rule: SoftBounceRule = { limit: 2, windowMs: 7 * DAY };
    const first = await makeMessage(address);
    const second = await makeMessage(address);
    await record(first, "soft_bounce", at(0), { rule });
    await record(second, "soft_bounce", new Date(at(7).getTime() + 1000), { rule });
    expect(await entries(a, address)).toEqual([]);
  });

  it("starts the count again after a delivery", async () => {
    const address = newAddress();
    await bounce(address, 2);
    const delivered = await makeMessage(address);
    await record(delivered, "delivered", at(2.5), { rule: RULE });
    const id = await makeMessage(address);
    await record(id, "soft_bounce", at(3), { rule: RULE });
    // Two before the delivery, one after: not enough.
    expect(await entries(a, address)).toEqual([]);
    const next = await makeMessage(address);
    await record(next, "soft_bounce", at(4), { rule: RULE });
    expect(await entries(a, address)).toEqual([]);
    const last = await makeMessage(address);
    await record(last, "soft_bounce", at(5), { rule: RULE });
    expect(await entries(a, address)).toHaveLength(1);
  });

  it("counts only the contact's own soft bounces, in the account", async () => {
    const mine = newAddress();
    const other = newAddress();
    await bounce(other, 2);
    await bounce(mine, 2);
    expect(await entries(a, mine)).toEqual([]);
    expect(await entries(a, other)).toEqual([]);
    // The same address in another account has its own count.
    const inB = await makeMessage(mine, b);
    await record(inB, "soft_bounce", at(2), { rule: RULE, accountId: b });
    expect(await entries(b, mine)).toEqual([]);
    expect(await entries(a, mine)).toEqual([]);
  });

  it("does not run on other event types", async () => {
    const address = newAddress();
    await bounce(address, 2);
    const id = await makeMessage(address);
    await record(id, "delivered", at(2), { rule: RULE });
    expect(await entries(a, address)).toEqual([]);
  });

  it("keeps a hard bounce blocking all mail, and does not narrow it", async () => {
    const address = newAddress();
    const hard = await makeMessage(address);
    const soft = [
      await makeMessage(address),
      await makeMessage(address),
      await makeMessage(address),
    ];
    await record(hard, "hard_bounce", at(0), { rule: RULE });
    for (const [day, id] of soft.entries())
      await record(id, "soft_bounce", at(day), { rule: RULE });
    const rows = await entries(a, address);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "bounce", scope: "all" });
  });

  it("does not widen an unsubscribe, and leaves the first reason", async () => {
    const address = newAddress();
    await db.insert(contacts).values({ accountId: a, email: address }).onConflictDoNothing();
    await db
      .insert(suppressions)
      .values({ accountId: a, email: address, reason: "unsubscribe", scope: "marketing" });
    await bounce(address, 3);
    const rows = await entries(a, address);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "unsubscribe", scope: "marketing" });
  });

  it("gives another account no block for the same address", async () => {
    const address = newAddress();
    await bounce(address, 3);
    expect(await entries(b, address)).toEqual([]);
  });
});
