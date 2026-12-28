import { env } from "cloudflare:workers";
import { createR2BodyStore, type SesEventJob, sendTransactional } from "@altsend/core";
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
import worker from "./index.js";
import type { JobMessage } from "./queue-handler.js";

// A reject and a delay on the SES news queue (D-055), in the real Cloudflare runtime with a real
// Postgres through a Hyperdrive binding. Needs a migrated Postgres: set DATABASE_URL.

const QUEUE = "altsend-ses-events";

function makeEnv() {
  return {
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    SES_EVENTS_QUEUE_NAME: (env as unknown as { SES_EVENTS_QUEUE_NAME: string })
      .SES_EVENTS_QUEUE_NAME,
  } as unknown as Parameters<typeof worker.queue>[1];
}

function makeMessage(body: unknown) {
  const calls: string[] = [];
  const message: JobMessage = {
    body,
    ack: () => {
      calls.push("ack");
    },
    retry: () => {
      calls.push("retry");
    },
  };
  return { message, calls };
}

const run = (messages: JobMessage[]) =>
  worker.queue(
    { queue: QUEUE, messages } as unknown as Parameters<typeof worker.queue>[0],
    makeEnv(),
  );

describe("a reject and a delay on the SES news queue", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const bodies = createR2BodyStore(env.BODIES);
  let account = "";
  let counter = 0;

  beforeAll(async () => {
    const [row] = await db.insert(accounts).values({ name: "Example Reject News" }).returning();
    if (!row) throw new Error("Setup failed.");
    account = row.id;
    await db
      .insert(domains)
      .values({ accountId: account, name: "verified.example.com", status: "verified" });
  });

  afterAll(async () => {
    await db.delete(emailEvents).where(eq(emailEvents.accountId, account));
    await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, account));
    await db.delete(messages).where(eq(messages.accountId, account));
    await db.delete(suppressions).where(eq(suppressions.accountId, account));
    await db.delete(contacts).where(eq(contacts.accountId, account));
    await db.delete(domains).where(eq(domains.accountId, account));
    await db.delete(accounts).where(eq(accounts.id, account));
    await close();
  });

  async function makeSentMessage() {
    const address = `recipient${++counter}@example.org`;
    const result = await sendTransactional(
      db,
      {
        accountId: account,
        actor: { type: "system" },
        from: "hello@verified.example.com",
        to: address,
        subject: "Example subject",
        text: "Example body.",
      },
      { bodies },
    );
    if (!result.ok) throw new Error("Setup failed.");
    await db
      .update(messages)
      .set({ status: "sent", sentAt: new Date() })
      .where(eq(messages.id, result.messageId));
    return { messageId: result.messageId, address };
  }
  const jobFor = (messageId: string, type: SesEventJob["type"]): SesEventJob => ({
    messageId,
    type,
    sourceEventId: `ses:${type}:${messageId}`,
    occurredAt: "2026-12-23T12:00:00Z",
  });
  const rowOf = async (id: string) => {
    const [found] = await db.select().from(messages).where(eq(messages.id, id));
    if (!found) throw new Error("The message is gone.");
    return found;
  };
  const suppressionsOf = (address: string) =>
    db
      .select()
      .from(suppressions)
      .where(and(eq(suppressions.accountId, account), eq(suppressions.email, address)));

  it("fails the email on a reject, keeps the address free, and acknowledges", async () => {
    const { messageId, address } = await makeSentMessage();
    const one = makeMessage(jobFor(messageId, "reject"));

    await run([one.message]);

    expect(one.calls).toEqual(["ack"]);
    expect(await rowOf(messageId)).toMatchObject({
      status: "failed",
      failureCode: "ses_reject_event",
    });
    expect(await suppressionsOf(address)).toEqual([]);
    expect(
      await db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId)),
    ).toMatchObject([{ type: "reject" }]);
  });

  it("saves a delay, leaves the email as it was, and acknowledges", async () => {
    const { messageId, address } = await makeSentMessage();
    const one = makeMessage(jobFor(messageId, "delivery_delay"));

    await run([one.message]);

    expect(one.calls).toEqual(["ack"]);
    expect(await rowOf(messageId)).toMatchObject({ status: "sent", failureCode: null });
    expect(await suppressionsOf(address)).toEqual([]);
    expect(
      await db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId)),
    ).toMatchObject([{ type: "delivery_delay" }]);
  });

  it("still delivers after a delay", async () => {
    const { messageId } = await makeSentMessage();
    await run([makeMessage(jobFor(messageId, "delivery_delay")).message]);
    await run([makeMessage(jobFor(messageId, "delivered")).message]);
    expect((await rowOf(messageId)).status).toBe("delivered");
  });

  it("saves the same reject once when it comes twice in one batch", async () => {
    const { messageId } = await makeSentMessage();
    const a = makeMessage(jobFor(messageId, "reject"));
    const b = makeMessage(jobFor(messageId, "reject"));
    await run([a.message, b.message]);
    expect(a.calls).toEqual(["ack"]);
    expect(b.calls).toEqual(["ack"]);
    expect(
      await db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId)),
    ).toHaveLength(1);
  });
});
