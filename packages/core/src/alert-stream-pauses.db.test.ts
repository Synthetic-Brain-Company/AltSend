import {
  accounts,
  activityLogEntries,
  and,
  createDb,
  eq,
  inArray,
  members,
  streamPauses,
  user,
} from "@altsend/db";
import type { SendRawEmailInput, SendRawEmailResult } from "@altsend/email";
import { afterAll, describe, expect, it } from "vitest";
import {
  alertStreamPauses,
  buildPauseAlert,
  type PauseAlertConfig,
  type PauseAlertDeps,
} from "./alert-stream-pauses.js";
import { type PauseReason, pauseStream, type StreamName } from "./pause-stream.js";

// Needs a migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

// The job looks at every active pause in the database, and other tests share it. So each test
// follows only its own pause: an email of a pause has a message ID that starts with the ID of the
// pause, and a count is taken from those emails and from the rows of the test.
const CONFIG: PauseAlertConfig = {
  from: "alerts@example.com",
  fromName: "Example Alerts",
  dashboardUrl: "https://app.example.com/streams",
  limit: 1000,
};

const OK: SendRawEmailResult = { ok: true, sesMessageId: "ses-example" };
const FAILED: SendRawEmailResult = {
  ok: false,
  error: {
    code: "ses_unavailable",
    message: "Example failure.",
    retryable: true,
    maybeSent: false,
  },
};

describe("alertStreamPauses", () => {
  const { db, close } = createDb(connectionString);
  const suffix = Math.random().toString(36).slice(2, 10);
  const accountIds: string[] = [];
  const userIds: string[] = [];
  let counter = 0;

  // An account with people in the roles that are asked for. The address of each person is made up
  // and unique, and the test reads it back from the email.
  async function makeAccount(roles: ("owner" | "admin" | "developer" | "marketer")[]) {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Alert ${suffix} ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const people: { role: string; email: string }[] = [];
    for (const role of roles) {
      const email = `${role}-${suffix}-${++counter}@example.org`;
      const [person] = await db
        .insert(user)
        .values({ name: `Example ${role}`, email })
        .returning();
      if (!person) throw new Error("Setup failed.");
      userIds.push(person.id);
      await db.insert(members).values({ accountId: account.id, userId: person.id, role });
      people.push({ role, email });
    }
    return { accountId: account.id, people };
  }

  async function makePause(
    accountId: string,
    stream: StreamName = "transactional",
    reason: PauseReason = "bounce_rate",
  ) {
    const { pauseId } = await pauseStream(db, {
      accountId,
      actor: { type: "system" },
      stream,
      reason,
    });
    return pauseId;
  }

  function makeDeps(over: Partial<PauseAlertDeps> = {}) {
    const sent: SendRawEmailInput[] = [];
    const deps: PauseAlertDeps = {
      now: () => new Date(),
      takeSlot: async () => ({ allowed: true }),
      send: async (input) => {
        sent.push(input);
        return OK;
      },
      ...over,
    };
    return { sent, deps };
  }

  const emailsOf = (sent: SendRawEmailInput[], pauseId: string) =>
    sent.filter((input) => input.messageId.startsWith(`${pauseId}_`));
  const recipientOf = (input: SendRawEmailInput) => /^To: (.+)$/m.exec(input.mime)?.[1] ?? "";
  // The words of the email, read back from the raw mime: the part after the headers is base64.
  const wordsOf = (input: SendRawEmailInput) =>
    new TextDecoder().decode(
      Uint8Array.from(atob((input.mime.split("\r\n\r\n")[1] ?? "").replace(/\s+/g, "")), (c) =>
        c.charCodeAt(0),
      ),
    );
  const rowOf = async (pauseId: string) => {
    const [row] = await db.select().from(streamPauses).where(eq(streamPauses.id, pauseId));
    if (!row) throw new Error("The pause is gone.");
    return row;
  };
  const logOf = (accountId: string) =>
    db
      .select()
      .from(activityLogEntries)
      .where(
        and(
          eq(activityLogEntries.accountId, accountId),
          eq(activityLogEntries.actorType, "system"),
        ),
      );

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(members).where(eq(members.accountId, id));
    }
    if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds));
    for (const id of accountIds) await db.delete(accounts).where(eq(accounts.id, id));
    await close();
  });

  it("tells each owner and each admin, and nobody else, and only once", async () => {
    const { accountId, people } = await makeAccount(["owner", "admin", "developer", "marketer"]);
    const pauseId = await makePause(accountId);
    const { sent, deps } = makeDeps();

    const summary = await alertStreamPauses(db, deps, CONFIG);

    // Other pauses in the shared database may be told in this run too, so these are lower bounds.
    expect(summary.pauses).toBeGreaterThanOrEqual(1);
    expect(summary.emails).toBeGreaterThanOrEqual(2);
    const mine = emailsOf(sent, pauseId);
    expect(mine.map(recipientOf).sort()).toEqual(
      people
        .filter((person) => person.role === "owner" || person.role === "admin")
        .map((person) => person.email)
        .sort(),
    );
    expect((await rowOf(pauseId)).alertedAt).not.toBeNull();
    // Each email has its own message ID, so no two collide in the outbox or in the events.
    expect(new Set(mine.map((input) => input.messageId)).size).toBe(mine.length);

    // A second run finds nothing to tell for this pause.
    const again = makeDeps();
    await alertStreamPauses(db, again.deps, CONFIG);
    expect(emailsOf(again.sent, pauseId)).toEqual([]);
  });

  it("writes one plain alert, from the settings, with the reason and the link", async () => {
    const { accountId } = await makeAccount(["owner"]);
    const pauseId = await makePause(accountId, "marketing", "complaint_rate");
    const { sent, deps } = makeDeps();

    await alertStreamPauses(db, deps, CONFIG);

    const [email] = emailsOf(sent, pauseId);
    expect(email?.messageId).toBe(`${pauseId}_0`);
    const mime = email?.mime ?? "";
    expect(mime).toContain("From: Example Alerts <alerts@example.com>");
    // The subject is plain ASCII, so it is in the header as it is.
    expect(mime).toContain("Subject: Your marketing emails are paused");
    // The words that the person reads, taken from the email that was sent.
    const words = email === undefined ? "" : wordsOf(email);
    expect(words).toContain("We paused your marketing emails.");
    expect(words).toContain("What happened: Too many people marked your emails as spam.");
    expect(words).toContain("Broadcasts and other marketing emails are not sent");
    expect(words).toContain("Open the dashboard: https://app.example.com/streams");
    expect(words).not.toContain("@");
  });

  it("leaves out the link and the name when the settings have none", async () => {
    const { accountId } = await makeAccount(["owner"]);
    const pauseId = await makePause(accountId);
    const { sent, deps } = makeDeps();

    await alertStreamPauses(db, deps, { from: "alerts@example.com", limit: 1000 });

    const [email] = emailsOf(sent, pauseId);
    expect(email?.mime).toContain("From: alerts@example.com");
    const words = email === undefined ? "" : wordsOf(email);
    expect(words).toContain("We paused your transactional emails.");
    expect(words).toContain("Too many of your emails bounced.");
    expect(words).toContain("Emails such as password resets and receipts are not sent");
    expect(words).not.toMatch(/dashboard|https?:/i);
  });

  it("never sends the people of one account the alert of another", async () => {
    const a = await makeAccount(["owner"]);
    const b = await makeAccount(["owner", "admin"]);
    const pauseA = await makePause(a.accountId);
    const { sent, deps } = makeDeps();

    await alertStreamPauses(db, deps, CONFIG);

    expect(emailsOf(sent, pauseA).map(recipientOf)).toEqual([a.people[0]?.email]);
    const every = sent.map(recipientOf);
    for (const person of b.people) expect(every).not.toContain(person.email);
  });

  it("does not tell about a pause that a person lifted first", async () => {
    const { accountId } = await makeAccount(["owner"]);
    const pauseId = await makePause(accountId);
    await db.update(streamPauses).set({ liftedAt: new Date() }).where(eq(streamPauses.id, pauseId));
    const { sent, deps } = makeDeps();

    await alertStreamPauses(db, deps, CONFIG);

    expect(emailsOf(sent, pauseId)).toEqual([]);
    expect((await rowOf(pauseId)).alertedAt).toBeNull();
  });

  it("does not let an old lifted pause or an old told pause take the place of a new one", async () => {
    // Takes what is already waiting, so the pauses of this test are the only ones left.
    await alertStreamPauses(db, makeDeps().deps, CONFIG);
    const lifted = await makeAccount(["owner"]);
    const liftedPause = await makePause(lifted.accountId);
    await db
      .update(streamPauses)
      .set({ liftedAt: new Date() })
      .where(eq(streamPauses.id, liftedPause));
    const told = await makeAccount(["owner"]);
    const toldPause = await makePause(told.accountId);
    await db
      .update(streamPauses)
      .set({ alertedAt: new Date() })
      .where(eq(streamPauses.id, toldPause));
    const live = await makeAccount(["owner"]);
    const livePause = await makePause(live.accountId);
    const { sent, deps } = makeDeps();

    // The limit is 1, and both old pauses are older than the new one. If either were looked at,
    // it would use the only place, and the new pause would wait for the next run.
    await alertStreamPauses(db, deps, { ...CONFIG, limit: 1 });

    expect(emailsOf(sent, livePause)).toHaveLength(1);
    expect(emailsOf(sent, liftedPause)).toEqual([]);
    expect(emailsOf(sent, toldPause)).toEqual([]);
  });

  it("does not tell a pause that a person lifted after the run had looked at it", async () => {
    await alertStreamPauses(db, makeDeps().deps, CONFIG);
    const first = await makeAccount(["owner"]);
    const second = await makeAccount(["owner"]);
    const firstPause = await makePause(first.accountId);
    const secondPause = await makePause(second.accountId);
    const sent: SendRawEmailInput[] = [];
    const deps: PauseAlertDeps = {
      now: () => new Date(),
      takeSlot: async () => ({ allowed: true }),
      send: async (input) => {
        sent.push(input);
        // While the first pause is told, a person lifts the second one.
        if (input.messageId.startsWith(`${firstPause}_`)) {
          await db
            .update(streamPauses)
            .set({ liftedAt: new Date() })
            .where(eq(streamPauses.id, secondPause));
        }
        return OK;
      },
    };

    await alertStreamPauses(db, deps, CONFIG);

    expect(emailsOf(sent, firstPause)).toHaveLength(1);
    expect(emailsOf(sent, secondPause)).toEqual([]);
    expect((await rowOf(secondPause)).alertedAt).toBeNull();
  });

  it("tells a new pause of the same stream after the first one was lifted", async () => {
    const { accountId } = await makeAccount(["owner"]);
    const first = await makePause(accountId);
    await alertStreamPauses(db, makeDeps().deps, CONFIG);
    await db.update(streamPauses).set({ liftedAt: new Date() }).where(eq(streamPauses.id, first));
    const second = await makePause(accountId);
    expect(second).not.toBe(first);
    const { sent, deps } = makeDeps();

    await alertStreamPauses(db, deps, CONFIG);

    expect(emailsOf(sent, second)).toHaveLength(1);
    expect(emailsOf(sent, first)).toEqual([]);
  });

  it("tells each person once when two runs start at the same time", async () => {
    const { accountId } = await makeAccount(["owner", "admin"]);
    const pauseId = await makePause(accountId);
    const one = makeDeps();
    const two = makeDeps();

    await Promise.all([
      alertStreamPauses(db, one.deps, CONFIG),
      alertStreamPauses(db, two.deps, CONFIG),
    ]);

    expect(emailsOf(one.sent, pauseId).length + emailsOf(two.sent, pauseId).length).toBe(2);
  });

  it("gives the pause back when no email could be sent, and tells it at the next run", async () => {
    const { accountId } = await makeAccount(["owner"]);
    const pauseId = await makePause(accountId);
    const down = makeDeps({ send: async () => FAILED });

    const summary = await alertStreamPauses(db, down.deps, CONFIG);

    expect(summary.failed).toBeGreaterThan(0);
    expect(summary.retry).toBeGreaterThan(0);
    expect((await rowOf(pauseId)).alertedAt).toBeNull();
    expect(
      (await logOf(accountId)).filter((row) => row.action.startsWith("stream.pause_alerted")),
    ).toEqual([]);

    const up = makeDeps();
    await alertStreamPauses(db, up.deps, CONFIG);
    expect(emailsOf(up.sent, pauseId)).toHaveLength(1);
    expect((await rowOf(pauseId)).alertedAt).not.toBeNull();
  });

  it("keeps the pause as told when at least one person was told", async () => {
    const { accountId } = await makeAccount(["owner", "admin"]);
    const pauseId = await makePause(accountId);
    let calls = 0;
    const half = makeDeps({
      send: async (input) => {
        if (!input.messageId.startsWith(`${pauseId}_`)) return OK;
        calls += 1;
        return calls === 1 ? OK : FAILED;
      },
    });

    await alertStreamPauses(db, half.deps, CONFIG);

    expect((await rowOf(pauseId)).alertedAt).not.toBeNull();
    const entries = (await logOf(accountId)).filter((row) =>
      row.action.startsWith("stream.pause_alerted"),
    );
    expect(entries).toHaveLength(1);
  });

  it("waits when the limiter holds the slot, sends nothing, and tells it later", async () => {
    const { accountId } = await makeAccount(["owner"]);
    const pauseId = await makePause(accountId);
    const held = makeDeps({
      takeSlot: async () => ({ allowed: false, reason: "rate", retryAfterMs: 500 }),
    });

    const summary = await alertStreamPauses(db, held.deps, CONFIG);

    expect(summary.held).toBeGreaterThan(0);
    expect(emailsOf(held.sent, pauseId)).toEqual([]);
    expect((await rowOf(pauseId)).alertedAt).toBeNull();

    const open = makeDeps();
    await alertStreamPauses(db, open.deps, CONFIG);
    expect(emailsOf(open.sent, pauseId)).toHaveLength(1);
  });

  it("asks the limiter once for each email", async () => {
    const { accountId } = await makeAccount(["owner", "admin"]);
    const pauseId = await makePause(accountId);
    let asked = 0;
    const counted = makeDeps({
      takeSlot: async () => {
        asked += 1;
        return { allowed: true };
      },
    });

    await alertStreamPauses(db, counted.deps, CONFIG);

    // Other pauses in the shared database may ask too, so this is a lower bound.
    expect(asked).toBeGreaterThanOrEqual(emailsOf(counted.sent, pauseId).length);
    expect(emailsOf(counted.sent, pauseId)).toHaveLength(2);
  });

  it("counts an account with no owner or admin, sends nothing and writes no alert entry", async () => {
    const { accountId } = await makeAccount(["developer", "marketer"]);
    const pauseId = await makePause(accountId);
    const { sent, deps } = makeDeps();

    const summary = await alertStreamPauses(db, deps, CONFIG);

    expect(emailsOf(sent, pauseId)).toEqual([]);
    expect(summary.noRecipients).toBeGreaterThan(0);
    // There is nobody to tell, so the pause stays taken, and the next run does not look at it.
    expect((await rowOf(pauseId)).alertedAt).not.toBeNull();
    expect(
      (await logOf(accountId)).filter((row) => row.action.startsWith("stream.pause_alerted")),
    ).toEqual([]);
  });

  it("writes one entry in the activity log, as the system, that names the pause only", async () => {
    const { accountId, people } = await makeAccount(["owner", "admin"]);
    const pauseId = await makePause(accountId, "transactional", "ses_block");
    await alertStreamPauses(db, makeDeps().deps, CONFIG);

    const entries = (await logOf(accountId)).filter((row) =>
      row.action.startsWith("stream.pause_alerted"),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: "stream.pause_alerted.transactional",
      actorType: "system",
      actorId: null,
      targetType: "stream_pause",
      targetId: pauseId,
    });
    const text = JSON.stringify(entries);
    for (const person of people) expect(text).not.toContain(person.email);
  });

  it("returns counts only: no address, no name and no ID", async () => {
    const { accountId, people } = await makeAccount(["owner"]);
    await makePause(accountId);
    const summary = await alertStreamPauses(db, makeDeps().deps, CONFIG);

    expect(Object.keys(summary).sort()).toEqual(
      ["emails", "failed", "held", "noRecipients", "pauses", "retry"].sort(),
    );
    for (const value of Object.values(summary)) expect(typeof value).toBe("number");
    expect(JSON.stringify(summary)).not.toContain(people[0]?.email ?? "x");
  });

  it("does not send an email that it could not build, and gives the pause back", async () => {
    const { accountId } = await makeAccount(["owner"]);
    const pauseId = await makePause(accountId);
    const { sent, deps } = makeDeps();

    const summary = await alertStreamPauses(db, deps, { ...CONFIG, from: "not an address" });

    expect(emailsOf(sent, pauseId)).toEqual([]);
    expect(summary.failed).toBeGreaterThan(0);
    expect((await rowOf(pauseId)).alertedAt).toBeNull();
  });

  it("looks at the oldest pauses first, and no more than the limit", async () => {
    // Takes what is already waiting, so the pauses of this test are the only ones left.
    await alertStreamPauses(db, makeDeps().deps, CONFIG);
    const first = await makeAccount(["owner"]);
    const second = await makeAccount(["owner"]);
    const third = await makeAccount(["owner"]);
    const one = await makePause(first.accountId);
    const two = await makePause(second.accountId);
    const three = await makePause(third.accountId);
    const { sent, deps } = makeDeps();

    const summary = await alertStreamPauses(db, deps, { ...CONFIG, limit: 2 });

    expect(summary.pauses).toBeLessThanOrEqual(2);
    const told = [one, two, three].filter((id) => emailsOf(sent, id).length > 0);
    expect(told.length).toBeLessThanOrEqual(2);
    // The newest waits for the next run.
    expect(told).not.toContain(three);
    await alertStreamPauses(db, deps, CONFIG);
    expect(emailsOf(sent, three)).toHaveLength(1);
  });
});

describe("buildPauseAlert", () => {
  const streams: StreamName[] = ["transactional", "marketing"];
  const reasons: PauseReason[] = ["bounce_rate", "complaint_rate", "ses_block"];

  it.each(streams.flatMap((stream) => reasons.map((reason) => [stream, reason] as const)))(
    "has plain words for %s and %s",
    (stream, reason) => {
      const alert = buildPauseAlert({ stream, reason }, "https://app.example.com/streams");
      expect(alert.subject).toBe(`Your ${stream} emails are paused`);
      expect(alert.text).toContain(`We paused your ${stream} emails.`);
      expect(alert.text).not.toMatch(/undefined|null|\[object/);
      // Short lines of plain text, and a line for each part.
      expect(alert.text).toContain("What happened:");
      expect(alert.text).toContain("What this means:");
      expect(alert.text).toContain("What to do:");
    },
  );

  it("uses a different reason text for each reason", () => {
    const texts = reasons.map((reason) => buildPauseAlert({ stream: "marketing", reason }).text);
    expect(new Set(texts).size).toBe(3);
  });

  it("leaves out the link when the address is empty", () => {
    const alert = buildPauseAlert({ stream: "marketing", reason: "bounce_rate" }, "");
    expect(alert.text).not.toMatch(/dashboard|https?:/i);
  });

  it("holds no address and no name of a person", () => {
    const alert = buildPauseAlert({ stream: "marketing", reason: "bounce_rate" }, undefined);
    expect(alert.text).not.toContain("@");
  });
});
