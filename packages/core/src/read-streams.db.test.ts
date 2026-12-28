import { accounts, activityLogEntries, createDb, eq, sql, streamPauses } from "@altsend/db";
import { afterAll, describe, expect, it } from "vitest";
import type { KeyCaller } from "./api-keys.js";
import { getStreamsAs } from "./read-streams.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

type Reason = "bounce_rate" | "complaint_rate" | "ses_block";

describe("getStreamsAs", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Streams ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    return account.id;
  }

  const caller = (accountId: string, scopes: KeyCaller["scopes"] = ["emails:read"]): KeyCaller => ({
    kind: "key",
    accountId,
    keyId: "key_example",
    scopes,
  });

  async function addPause(
    accountId: string,
    stream: "transactional" | "marketing",
    reason: Reason,
    options: { at?: string; lifted?: boolean } = {},
  ) {
    const [pause] = await db
      .insert(streamPauses)
      .values({
        accountId,
        stream,
        reason,
        ...(options.lifted === true ? { liftedAt: new Date("2026-12-23T09:00:00Z") } : {}),
      })
      .returning();
    if (!pause) throw new Error("Setup failed.");
    if (options.at !== undefined) {
      await db.execute(
        sql`update stream_pauses set created_at = ${options.at}::timestamptz where id = ${pause.id}`,
      );
    }
    return pause.id;
  }

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it("gives both streams as running, in a fixed order, for an account with no pause", async () => {
    const account = await makeAccount();
    expect(await getStreamsAs(db, caller(account))).toEqual({
      ok: true,
      streams: [
        { stream: "transactional", status: "running", pause: null },
        { stream: "marketing", status: "running", pause: null },
      ],
    });
  });

  it("gives a paused marketing stream with its reason and time, and leaves transactional running", async () => {
    const account = await makeAccount();
    const id = await addPause(account, "marketing", "complaint_rate", {
      at: "2026-12-22T09:00:00.000000Z",
    });
    expect(await getStreamsAs(db, caller(account))).toEqual({
      ok: true,
      streams: [
        { stream: "transactional", status: "running", pause: null },
        {
          stream: "marketing",
          status: "paused",
          pause: { id, reason: "complaint_rate", pausedAt: new Date("2026-12-22T09:00:00.000Z") },
        },
      ],
    });
  });

  it("gives a paused transactional stream and leaves marketing running", async () => {
    const account = await makeAccount();
    const id = await addPause(account, "transactional", "ses_block");
    const result = await getStreamsAs(db, caller(account));
    expect(result.ok && result.streams).toEqual([
      {
        stream: "transactional",
        status: "paused",
        pause: { id, reason: "ses_block", pausedAt: expect.any(Date) },
      },
      { stream: "marketing", status: "running", pause: null },
    ]);
  });

  it("gives both streams as paused when both are", async () => {
    const account = await makeAccount();
    await addPause(account, "transactional", "bounce_rate");
    await addPause(account, "marketing", "bounce_rate");
    const result = await getStreamsAs(db, caller(account));
    expect(result.ok && result.streams.map((s) => s.status)).toEqual(["paused", "paused"]);
  });

  it.each(["bounce_rate", "complaint_rate", "ses_block"] as const)(
    "gives the reason %s as it is stored",
    async (reason) => {
      const account = await makeAccount();
      await addPause(account, "marketing", reason);
      const result = await getStreamsAs(db, caller(account));
      expect(result.ok && result.streams[1]?.pause?.reason).toBe(reason);
    },
  );

  it("treats a lifted pause as running", async () => {
    const account = await makeAccount();
    await addPause(account, "marketing", "bounce_rate", { lifted: true });
    const result = await getStreamsAs(db, caller(account));
    expect(result.ok && result.streams[1]).toEqual({
      stream: "marketing",
      status: "running",
      pause: null,
    });
  });

  it("gives the active pause when a stream has a lifted pause and a new one", async () => {
    const account = await makeAccount();
    await addPause(account, "marketing", "bounce_rate", {
      lifted: true,
      at: "2026-12-20T09:00:00Z",
    });
    const active = await addPause(account, "marketing", "complaint_rate", {
      at: "2026-12-24T09:00:00Z",
    });
    const result = await getStreamsAs(db, caller(account));
    expect(result.ok && result.streams[1]).toEqual({
      stream: "marketing",
      status: "paused",
      pause: {
        id: active,
        reason: "complaint_rate",
        pausedAt: new Date("2026-12-24T09:00:00.000Z"),
      },
    });
  });

  it("never gives the pause of another account", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const other = await addPause(theirs, "marketing", "bounce_rate");
    await addPause(theirs, "transactional", "ses_block");
    const result = await getStreamsAs(db, caller(mine));
    expect(result.ok && result.streams.map((s) => s.status)).toEqual(["running", "running"]);
    expect(JSON.stringify(result)).not.toContain(other);
  });

  it("refuses a key without the emails:read scope", async () => {
    const account = await makeAccount();
    await addPause(account, "marketing", "bounce_rate");
    for (const scopes of [["contacts:read"], ["domains:read"], []] as KeyCaller["scopes"][]) {
      expect(await getStreamsAs(db, caller(account, scopes))).toEqual({
        ok: false,
        error: {
          code: "missing_scope",
          message: "This API key cannot read emails. Use a key with the emails:read scope.",
        },
      });
    }
  });

  it("writes nothing to the activity log", async () => {
    const account = await makeAccount();
    await addPause(account, "marketing", "bounce_rate");
    await getStreamsAs(db, caller(account));
    expect(
      await db.select().from(activityLogEntries).where(eq(activityLogEntries.accountId, account)),
    ).toEqual([]);
  });
});
