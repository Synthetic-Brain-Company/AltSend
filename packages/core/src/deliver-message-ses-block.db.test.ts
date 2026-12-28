import {
  accounts,
  activityLogEntries,
  contacts,
  createDb,
  domains,
  eq,
  messages,
  streamPauses,
  suppressions,
} from "@altsend/db";
import type { SendRawEmailResult } from "@altsend/email";
import { afterAll, describe, expect, it } from "vitest";
import {
  assertDeliverMessageConfig,
  type DeliverMessageConfig,
  deliverMessage,
} from "./deliver-message.js";
import { liftStreamPause } from "./lift-stream-pause.js";

// What deliverMessage does when SES says the whole sending account cannot send (D-053). Needs a
// migrated Postgres. Run `pnpm db:migrate:local`, then `pnpm test:db`.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and set it.",
  );
}

const config: DeliverMessageConfig = {
  pausedRetryAfterMs: 60_000,
  sesRetryAfterMs: 5_000,
  sesBlockErrorTypes: ["AccountSuspendedException", "SendingPausedException"],
};
const NOW = new Date("2026-12-22T12:00:00.000Z");

const sesFailure = (
  errorType: string | undefined,
  flags: {
    code?:
      | "ses_rejected"
      | "ses_invalid_request"
      | "ses_unavailable"
      | "ses_throttled"
      | "ses_auth";
    retryable?: boolean;
    maybeSent?: boolean;
  } = {},
): SendRawEmailResult => ({
  ok: false,
  error: {
    code: flags.code ?? "ses_rejected",
    message: "An example error.",
    retryable: flags.retryable ?? false,
    maybeSent: flags.maybeSent ?? false,
    httpStatus: 400,
    ...(errorType === undefined ? {} : { errorType }),
  },
});

describe("deliverMessage and an SES account block", () => {
  const { db, close } = createDb(connectionString);
  const accountIds: string[] = [];
  let counter = 0;

  async function makeAccount() {
    const [account] = await db
      .insert(accounts)
      .values({ name: `Example Block ${++counter}` })
      .returning();
    if (!account) throw new Error("Setup failed.");
    accountIds.push(account.id);
    const [domain] = await db
      .insert(domains)
      .values({ accountId: account.id, name: "verified.example.com", status: "verified" })
      .returning();
    if (!domain) throw new Error("Setup failed.");
    return { accountId: account.id, domainId: domain.id };
  }
  type Setup = Awaited<ReturnType<typeof makeAccount>>;

  async function queue(setup: Setup) {
    const to = `person${++counter}@example.org`;
    const [contact] = await db
      .insert(contacts)
      .values({ accountId: setup.accountId, email: to })
      .returning();
    if (!contact) throw new Error("Setup failed.");
    const [message] = await db
      .insert(messages)
      .values({
        accountId: setup.accountId,
        domainId: setup.domainId,
        contactId: contact.id,
        stream: "transactional",
        fromAddress: "hello@verified.example.com",
        subject: "Example subject",
        status: "queued",
      })
      .returning();
    if (!message) throw new Error("Setup failed.");
    return { id: message.id, to };
  }

  const rowOf = async (id: string) => {
    const [row] = await db.select().from(messages).where(eq(messages.id, id));
    if (!row) throw new Error("The message is gone.");
    return row;
  };
  const pausesOf = (accountId: string) =>
    db.select().from(streamPauses).where(eq(streamPauses.accountId, accountId));

  const run = (
    setup: Setup,
    messageId: string,
    answer: SendRawEmailResult,
    useConfig: DeliverMessageConfig = config,
  ) => {
    const sent: string[] = [];
    return deliverMessage(
      db,
      {
        now: () => NOW,
        loadBody: async () => ({ text: "Hello from the test." }),
        takeSlot: async () => ({ allowed: true }),
        send: async (input) => {
          sent.push(input.messageId);
          return answer;
        },
      },
      useConfig,
      { accountId: setup.accountId, messageId },
    ).then((result) => ({ result, sent }));
  };

  afterAll(async () => {
    for (const id of accountIds) {
      await db.delete(streamPauses).where(eq(streamPauses.accountId, id));
      await db.delete(suppressions).where(eq(suppressions.accountId, id));
      await db.delete(activityLogEntries).where(eq(activityLogEntries.accountId, id));
      await db.delete(messages).where(eq(messages.accountId, id));
      await db.delete(contacts).where(eq(contacts.accountId, id));
      await db.delete(domains).where(eq(domains.accountId, id));
      await db.delete(accounts).where(eq(accounts.id, id));
    }
    await close();
  });

  it.each(["AccountSuspendedException", "SendingPausedException"])(
    "pauses the stream with ses_block and holds the email when SES says %s",
    async (errorType) => {
      const setup = await makeAccount();
      const message = await queue(setup);

      const { result } = await run(setup, message.id, sesFailure(errorType));

      expect(result).toEqual({ outcome: "retry", reason: "stream_paused", retryAfterMs: 60_000 });
      // The email is not failed and not claimed, so it goes out after the pause is lifted.
      expect(await rowOf(message.id)).toMatchObject({
        status: "queued",
        sendingStartedAt: null,
        failureCode: null,
      });
      const pauses = await pausesOf(setup.accountId);
      expect(pauses).toHaveLength(1);
      expect(pauses[0]).toMatchObject({
        stream: "transactional",
        reason: "ses_block",
        liftedAt: null,
      });
    },
  );

  it("logs the pause by ID, as the system, with no address", async () => {
    const setup = await makeAccount();
    const message = await queue(setup);
    await run(setup, message.id, sesFailure("AccountSuspendedException"));
    const [pause] = await pausesOf(setup.accountId);
    const entries = await db
      .select()
      .from(activityLogEntries)
      .where(eq(activityLogEntries.accountId, setup.accountId));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorType: "system",
      action: "stream.paused.transactional",
      targetId: pause?.id,
    });
    expect(JSON.stringify(entries)).not.toContain(message.to);
  });

  it("holds the next email without calling SES, because the stream is paused", async () => {
    const setup = await makeAccount();
    const first = await queue(setup);
    const second = await queue(setup);
    await run(setup, first.id, sesFailure("AccountSuspendedException"));

    const { result, sent } = await run(setup, second.id, sesFailure("AccountSuspendedException"));

    expect(result).toMatchObject({ outcome: "retry", reason: "stream_paused" });
    expect(sent).toEqual([]);
  });

  it("makes one pause when five emails hit the block at once", async () => {
    const setup = await makeAccount();
    const messagesToSend = await Promise.all(Array.from({ length: 5 }, () => queue(setup)));
    const results = await Promise.all(
      messagesToSend.map((message) =>
        run(setup, message.id, sesFailure("AccountSuspendedException")),
      ),
    );
    expect(results.every(({ result }) => result.outcome === "retry")).toBe(true);
    expect(await pausesOf(setup.accountId)).toHaveLength(1);
    for (const message of messagesToSend) {
      expect(await rowOf(message.id)).toMatchObject({ status: "queued", sendingStartedAt: null });
    }
  });

  it("sends the held email after an owner lifts the pause", async () => {
    const setup = await makeAccount();
    const message = await queue(setup);
    await run(setup, message.id, sesFailure("AccountSuspendedException"));
    await liftStreamPause(
      db,
      { kind: "person", accountId: setup.accountId, userId: "usr_exampleowner", role: "owner" },
      { stream: "transactional" },
    );

    const { result } = await run(setup, message.id, { ok: true, sesMessageId: "ses-example-1" });

    expect(result).toEqual({ outcome: "sent", sesMessageId: "ses-example-1" });
    expect(await rowOf(message.id)).toMatchObject({ status: "sent" });
  });

  it("only pauses the account whose email hit the block", async () => {
    const mine = await makeAccount();
    const theirs = await makeAccount();
    const message = await queue(mine);
    await run(mine, message.id, sesFailure("AccountSuspendedException"));
    expect(await pausesOf(theirs.accountId)).toEqual([]);
  });

  describe("an error that is not on the list", () => {
    it("still fails an email that SES refused, and does not pause", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const { result } = await run(setup, message.id, sesFailure("MessageRejected"));
      expect(result).toEqual({ outcome: "failed", code: "ses_rejected" });
      expect(await pausesOf(setup.accountId)).toEqual([]);
    });

    it("does not pause when SES gives no error name", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const { result } = await run(setup, message.id, sesFailure(undefined));
      expect(result).toEqual({ outcome: "failed", code: "ses_rejected" });
      expect(await pausesOf(setup.accountId)).toEqual([]);
    });

    it("matches a name exactly: a similar name does not pause", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const { result } = await run(setup, message.id, sesFailure("AccountSuspendedExceptionX"));
      expect(result).toMatchObject({ outcome: "failed" });
      expect(await pausesOf(setup.accountId)).toEqual([]);
    });
  });

  describe("the list is a setting", () => {
    it("pauses for a name that was added to the list", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const { result } = await run(setup, message.id, sesFailure("NewBlockException"), {
        ...config,
        sesBlockErrorTypes: ["NewBlockException"],
      });
      expect(result).toMatchObject({ outcome: "retry", reason: "stream_paused" });
      expect((await pausesOf(setup.accountId))[0]?.reason).toBe("ses_block");
    });

    it("does not pause when the list is empty or missing, and fails the email as before", async () => {
      for (const useConfig of [
        { ...config, sesBlockErrorTypes: [] },
        { pausedRetryAfterMs: 60_000, sesRetryAfterMs: 5_000 },
      ]) {
        const setup = await makeAccount();
        const message = await queue(setup);
        const { result } = await run(
          setup,
          message.id,
          sesFailure("AccountSuspendedException"),
          useConfig,
        );
        expect(result).toEqual({ outcome: "failed", code: "ses_rejected" });
        expect(await pausesOf(setup.accountId)).toEqual([]);
      }
    });

    it.each(["Not Plain", "", "With-Dash", "Error404", "A".repeat(81)])(
      "refuses the name %j in the list",
      (name) => {
        expect(() => assertDeliverMessageConfig({ ...config, sesBlockErrorTypes: [name] })).toThrow(
          "sesBlockErrorTypes must hold plain error names",
        );
      },
    );

    it("accepts a good list and no list", () => {
      expect(() => assertDeliverMessageConfig(config)).not.toThrow();
      expect(() =>
        assertDeliverMessageConfig({ pausedRetryAfterMs: 1, sesRetryAfterMs: 1 }),
      ).not.toThrow();
    });
  });

  describe("an unclear outcome comes first", () => {
    it("fails with outcome_unknown, and does not pause, when SES may have taken the email", async () => {
      const setup = await makeAccount();
      const message = await queue(setup);
      const { result } = await run(
        setup,
        message.id,
        sesFailure("AccountSuspendedException", {
          code: "ses_unavailable",
          retryable: true,
          maybeSent: true,
        }),
      );
      expect(result).toEqual({ outcome: "failed", code: "outcome_unknown" });
      expect(await pausesOf(setup.accountId)).toEqual([]);
    });
  });

  it("holds an SES key refusal as before, with no pause", async () => {
    const setup = await makeAccount();
    const message = await queue(setup);
    const { result } = await run(
      setup,
      message.id,
      sesFailure("AccessDeniedException", { code: "ses_auth" }),
    );
    expect(result).toMatchObject({ outcome: "retry", reason: "ses_auth" });
    expect(await pausesOf(setup.accountId)).toEqual([]);
  });
});
