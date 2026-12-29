import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  inArray,
  messages,
} from "@altsend/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BodyEraser, BodyRef } from "./body-store.js";
import { deleteOldBodies } from "./delete-old-bodies.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-29T12:00:00.000Z");
const RETENTION = 30 * DAY;
const run = Math.random().toString(36).slice(2, 8);

describe("deleteOldBodies (D-109)", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  const setups: { accountId: string; domainId: string; contactId: string }[] = [];

  async function makeSetup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Body Cleanup ${run} ${setups.length}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `bc${setups.length}-${run}.example.com`,
        status: "verified",
      })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: account.id, email: `bc${setups.length}-${run}@example.org` })
      .returning();
    if (!domain || !contact) throw new Error("Setup failed.");
    const setup = { accountId: account.id, domainId: domain.id, contactId: contact.id };
    setups.push(setup);
    return setup;
  }

  async function addMessage(
    setup: { accountId: string; domainId: string; contactId: string },
    changes: Partial<typeof messages.$inferInsert> & { ageDays?: number } = {},
  ) {
    const { ageDays = 40, ...rest } = changes;
    const [row] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: setup.contactId,
        stream: "transactional",
        fromAddress: `news@bc-${run}.example.com`,
        subject: "Example",
        status: "sent",
        createdAt: new Date(NOW.getTime() - ageDays * DAY),
        ...rest,
      })
      .returning({ id: messages.id });
    if (!row) throw new Error("Setup failed.");
    return row.id;
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    if (!row) throw new Error("The message is gone.");
    return row;
  };
  const logOf = (accountId: string) =>
    db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, accountId));

  function makeEraser(failFor: string[] = []) {
    const deleted: BodyRef[] = [];
    const eraser: BodyEraser = {
      async delete(ref) {
        if (failFor.includes(ref.messageId)) throw new Error("R2 is down.");
        deleted.push(ref);
      },
    };
    return { eraser, deleted };
  }
  const run30 = (eraser: BodyEraser, batchSize = 100) =>
    deleteOldBodies(db, { now: () => NOW, bodies: eraser }, { retentionMs: RETENTION, batchSize });

  beforeAll(async () => {
    // Start from an empty set of old ended emails of our own accounts only.
  });

  afterAll(async () => {
    await db.delete(messages).where(inArray(messages.accountId, accountIds));
    await db.delete(activityLogEntries).where(inArray(activityLogEntries.accountId, accountIds));
    await db.delete(contacts).where(inArray(contacts.accountId, accountIds));
    await db.delete(domains).where(inArray(domains.accountId, accountIds));
    await db.delete(accounts).where(inArray(accounts.id, accountIds));
    await close();
  });

  // A run looks at the whole table, so each test names its own emails and checks only those.
  const ours = (ids: string[]) => (ref: BodyRef) => ids.includes(ref.messageId);

  it("deletes the body of an old email that ended, and marks it", async () => {
    const setup = await makeSetup();
    const id = await addMessage(setup, { status: "sent" });
    const { eraser, deleted } = makeEraser();
    const summary = await run30(eraser, 100000);
    expect(summary.failed).toBe(0);
    expect(deleted.filter(ours([id]))).toEqual([{ accountId: setup.accountId, messageId: id }]);
    expect((await rowOf(id)).bodyDeletedAt).toEqual(NOW);
  });

  it.each(["sent", "delivered", "bounced", "complained", "failed"] as const)(
    "deletes the body of an old email that is %s",
    async (status) => {
      const setup = await makeSetup();
      const id = await addMessage(setup, { status });
      const { eraser, deleted } = makeEraser();
      await run30(eraser, 100000);
      expect(deleted.some(ours([id]))).toBe(true);
    },
  );

  it("keeps the body of an email that is still queued, however old", async () => {
    const setup = await makeSetup();
    const id = await addMessage(setup, { status: "queued", ageDays: 400 });
    const { eraser, deleted } = makeEraser();
    await run30(eraser, 100000);
    expect(deleted.some(ours([id]))).toBe(false);
    expect((await rowOf(id)).bodyDeletedAt).toBeNull();
  });

  it("keeps the body of an email that is younger than the retention time", async () => {
    const setup = await makeSetup();
    const young = await addMessage(setup, { ageDays: 29 });
    const { eraser, deleted } = makeEraser();
    await run30(eraser, 100000);
    expect(deleted.some(ours([young]))).toBe(false);
    expect((await rowOf(young)).bodyDeletedAt).toBeNull();
  });

  it("uses the retention time exactly: an email just over it goes, just under it stays", async () => {
    const setup = await makeSetup();
    const over = await addMessage(setup, { createdAt: new Date(NOW.getTime() - RETENTION - 1000) });
    const under = await addMessage(setup, {
      createdAt: new Date(NOW.getTime() - RETENTION + 1000),
    });
    const { eraser, deleted } = makeEraser();
    await run30(eraser, 100000);
    expect(deleted.some(ours([over]))).toBe(true);
    expect(deleted.some(ours([under]))).toBe(false);
  });

  it("does not delete a body twice: a marked email is skipped", async () => {
    const setup = await makeSetup();
    const id = await addMessage(setup);
    const first = makeEraser();
    await run30(first.eraser, 100000);
    const second = makeEraser();
    await run30(second.eraser, 100000);
    expect(first.deleted.some(ours([id]))).toBe(true);
    expect(second.deleted.some(ours([id]))).toBe(false);
  });

  it("goes through emails of every account and keeps each body path apart", async () => {
    const one = await makeSetup();
    const two = await makeSetup();
    const a = await addMessage(one);
    const b = await addMessage(two);
    const { eraser, deleted } = makeEraser();
    await run30(eraser, 100000);
    expect(deleted.find((ref) => ref.messageId === a)?.accountId).toBe(one.accountId);
    expect(deleted.find((ref) => ref.messageId === b)?.accountId).toBe(two.accountId);
  });

  it("deletes the oldest first and no more than the batch size", async () => {
    const setup = await makeSetup();
    // So old that these are the oldest emails in the whole table.
    const oldest = await addMessage(setup, { ageDays: 90000 });
    const older = await addMessage(setup, { ageDays: 89999 });
    const newer = await addMessage(setup, { ageDays: 89998 });
    const { eraser, deleted } = makeEraser();
    const summary = await run30(eraser, 2);
    expect(summary).toEqual({ found: 2, deleted: 2, failed: 0 });
    expect(deleted.map((ref) => ref.messageId)).toEqual([oldest, older]);
    expect((await rowOf(newer)).bodyDeletedAt).toBeNull();
    // The next run takes the next one.
    const next = makeEraser();
    await run30(next.eraser, 1);
    expect(next.deleted.map((ref) => ref.messageId)).toEqual([newer]);
  });

  it("does not mark an email when the delete failed, and tries it again next run", async () => {
    const setup = await makeSetup();
    const id = await addMessage(setup, { ageDays: 91000 });
    const broken = makeEraser([id]);
    const summary = await run30(broken.eraser, 1);
    expect(summary).toEqual({ found: 1, deleted: 0, failed: 1 });
    expect((await rowOf(id)).bodyDeletedAt).toBeNull();
    expect((await logOf(setup.accountId)).filter((e) => e.targetId === id)).toHaveLength(0);
    const fixed = makeEraser();
    const again = await run30(fixed.eraser, 1);
    expect(again.deleted).toBe(1);
    expect(fixed.deleted.map((ref) => ref.messageId)).toEqual([id]);
    expect((await rowOf(id)).bodyDeletedAt).toEqual(NOW);
  });

  it("goes on after one email fails, and counts the failure", async () => {
    const setup = await makeSetup();
    const bad = await addMessage(setup, { ageDays: 92000 });
    const good = await addMessage(setup, { ageDays: 91999 });
    const { eraser, deleted } = makeEraser([bad]);
    const summary = await run30(eraser, 2);
    expect(summary).toEqual({ found: 2, deleted: 1, failed: 1 });
    expect(deleted.map((ref) => ref.messageId)).toEqual([good]);
    expect((await rowOf(bad)).bodyDeletedAt).toBeNull();
    expect((await rowOf(good)).bodyDeletedAt).toEqual(NOW);
  });

  it("writes one log entry for each deleted body, by the system, with the email ID only", async () => {
    const setup = await makeSetup();
    const id = await addMessage(setup, { ageDays: 93000 });
    const { eraser } = makeEraser();
    await run30(eraser, 1);
    const entries = await logOf(setup.accountId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorType: "system",
      actorId: null,
      action: "message.body_deleted",
      targetType: "message",
      targetId: id,
    });
    expect(JSON.stringify(entries)).not.toContain("@example.org");
  });

  it("does nothing when no email is old enough", async () => {
    const { eraser, deleted } = makeEraser();
    const summary = await deleteOldBodies(
      db,
      { now: () => new Date(NOW.getTime() - 100000 * DAY), bodies: eraser },
      { retentionMs: RETENTION, batchSize: 100 },
    );
    expect(summary).toEqual({ found: 0, deleted: 0, failed: 0 });
    expect(deleted).toEqual([]);
  });

  it("does not mark an email that went back to queued after it was found", async () => {
    const setup = await makeSetup();
    const id = await addMessage(setup, { ageDays: 94000 });
    // The delete runs, and then the email is queued again before the mark. The mark must not
    // happen, and no log entry may be written.
    const raced: BodyEraser = {
      async delete() {
        await db.update(messages).set({ status: "queued" }).where(eq(messages.id, id));
      },
    };
    const summary = await run30(raced, 1);
    expect(summary.found).toBe(1);
    expect((await rowOf(id)).bodyDeletedAt).toBeNull();
    expect((await logOf(setup.accountId)).filter((e) => e.targetId === id)).toHaveLength(0);
  });
});
