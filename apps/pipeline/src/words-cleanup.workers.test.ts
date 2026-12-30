import { env } from "cloudflare:workers";
import { authenticateApiKey, createApiKey, createBroadcastDraftAs } from "@altsend/core";
import {
  accounts,
  activityLogEntries,
  apiKeys,
  broadcasts,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  senderIdentities,
} from "@altsend/db";
import { afterAll, describe, expect, it, vi } from "vitest";
import worker from "./index.js";

// The words cleanup, started by the timer, in the real Cloudflare runtime with a real Postgres
// (D-128). Needs a migrated Postgres: set DATABASE_URL.
//
// The retention here is 3000 days and the test rows are 4000 days old, so the job cannot touch a
// broadcast that another test file made in the same database.

const DAY = 24 * 60 * 60 * 1000;
const VERY_OLD = new Date(Date.now() - 4000 * DAY);
const on = { MARKETING_WORDS_RETENTION_DAYS: "3000", BODY_CLEANUP_BATCH_SIZE: "1000" };
const settings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "example-access-key-id",
  SES_SECRET_ACCESS_KEY: "example-secret-access-key",
  SES_CONFIGURATION_SET: "example-config-set",
  PAUSED_RETRY_AFTER_MS: "60000",
  SES_RETRY_AFTER_MS: "5000",
  SES_BLOCK_ERROR_TYPES: "AccountSuspendedException,SendingPausedException",
  SWEEP_MIN_AGE_MS: "900000",
  SWEEP_BATCH_SIZE: "500",
  STUCK_CLAIM_MIN_AGE_MS: "900000",
  AUTO_PAUSE_LOOKBACK_MS: "900000",
};

function makeEnv(extra: Record<string, string | undefined> = on) {
  return {
    SEND_LIMITER: env.SEND_LIMITER,
    BODIES: env.BODIES,
    HYPERDRIVE: (env as unknown as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE,
    MARKETING_QUEUE: { send: async () => {}, sendBatch: async () => {} },
    TRANSACTIONAL_QUEUE: { send: async () => {}, sendBatch: async () => {} },
    ...settings,
    ...extra,
  } as unknown as Parameters<typeof worker.scheduled>[1];
}
const timer = (environment: ReturnType<typeof makeEnv>) =>
  worker.scheduled({} as ScheduledController, environment);

describe("the words cleanup job", () => {
  const connectionString = (env as unknown as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE?.connectionString;
  if (connectionString === undefined) {
    throw new Error(
      "DATABASE_URL is not set. Start Postgres with `docker compose up -d`, run `pnpm db:migrate:local`, and set it.",
    );
  }
  const { db, close } = createDb(connectionString);
  const suffix = Math.random().toString(36).slice(2, 10);
  const accountIds: string[] = [];
  let counter = 0;

  async function setup() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Words Job ${suffix} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({
        accountId: account.id,
        name: `wj${counter}-${suffix}.example.com`,
        status: "verified",
      })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    const [sender] = await db
      .insert(senderIdentities)
      .values({
        accountId: account.id,
        domainId: domain.id,
        fromEmail: `news@${domain.name}`,
        fromName: "Example News",
      })
      .returning();
    if (!sender) throw new Error("Setup failed.");
    const made = await createApiKey(db, {
      accountId: account.id,
      actor: { type: "system" },
      name: "Example key",
      scopes: ["broadcasts:write", "broadcasts:read"],
    });
    if (!made.ok) throw new Error("Setup failed.");
    const auth = await authenticateApiKey(db, made.key.secret);
    if (!auth.ok) throw new Error("Setup failed.");
    return { accountId: account.id, domain, sender, key: auth.caller };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function made(s: Setup, status: "draft" | "sent") {
    const result = await createBroadcastDraftAs(db, s.key, {
      name: "December news",
      senderId: s.sender.id,
      subject: "What is new in December",
      bodyText: "Hello. Here is the news.",
    });
    if (!result.ok) throw new Error("Setup failed.");
    await db
      .update(broadcasts)
      .set({ status, updatedAt: VERY_OLD })
      .where(eq(broadcasts.id, result.broadcast.id));
    return result.broadcast.id;
  }
  const rowOf = async (id: string) => {
    const [row] = await db.select().from(broadcasts).where(eq(broadcasts.id, id));
    if (!row) throw new Error("Missing.");
    return row;
  };

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(broadcasts).where(eq(broadcasts.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(apiKeys).where(eq(apiKeys.accountId, id));
      await db.delete(senderIdentities).where(eq(senderIdentities.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("is off when the days are not set: nothing is wiped, however old", async () => {
    const s = await setup();
    const id = await made(s, "sent");
    await timer(makeEnv({}));
    expect((await rowOf(id)).wordsDeletedAt).toBeNull();
    expect((await rowOf(id)).bodyText).toBe("Hello. Here is the news.");
  });

  it("wipes an old sent broadcast and keeps an old draft", async () => {
    const s = await setup();
    const sent = await made(s, "sent");
    const draft = await made(s, "draft");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await timer(makeEnv());
      expect((await rowOf(sent)).wordsDeletedAt).not.toBeNull();
      expect((await rowOf(sent)).bodyText).toBe("");
      expect((await rowOf(draft)).wordsDeletedAt).toBeNull();
      expect((await rowOf(draft)).bodyText).toBe("Hello. Here is the news.");
    } finally {
      log.mockRestore();
    }
  });

  it("logs counts only: no account, no ID, no word of the text", async () => {
    const s = await setup();
    const id = await made(s, "sent");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await timer(makeEnv());
      const lines = log.mock.calls.map((call) => String(call[0]));
      const mine = lines.filter((line) => line.includes('"words_cleanup"'));
      expect(mine.length).toBe(1);
      const parsed = JSON.parse(mine[0] ?? "{}") as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual(["deleted", "event", "found"]);
      const everything = lines.join("\n");
      expect(everything).not.toContain(s.accountId);
      expect(everything).not.toContain(id);
      expect(everything).not.toContain("Hello");
    } finally {
      log.mockRestore();
    }
  });

  it("fails the run for a bad setting, names it, and shows no value", async () => {
    await expect(
      timer(
        makeEnv({ MARKETING_WORDS_RETENTION_DAYS: "soon-1234", BODY_CLEANUP_BATCH_SIZE: "10" }),
      ),
    ).rejects.toThrow(/MARKETING_WORDS_RETENTION_DAYS/);
    await expect(
      timer(
        makeEnv({ MARKETING_WORDS_RETENTION_DAYS: "soon-1234", BODY_CLEANUP_BATCH_SIZE: "10" }),
      ),
    ).rejects.not.toThrow(/soon-1234/);
  });

  it("needs the batch size when it is on", async () => {
    await expect(timer(makeEnv({ MARKETING_WORDS_RETENTION_DAYS: "3000" }))).rejects.toThrow(
      /BODY_CLEANUP_BATCH_SIZE/,
    );
  });
});
