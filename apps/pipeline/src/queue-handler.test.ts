import type { DeliverMessageResult } from "@altsend/core";
import { describe, expect, it } from "vitest";
import {
  delaySecondsFor,
  handleBatch,
  type Job,
  type JobMessage,
  MAX_DELAY_SECONDS,
  parseJob,
} from "./queue-handler.js";

const job: Job = { accountId: "acc_example0123456789abcd", messageId: "msg_example0123456789abcd" };

// A queue message that records what the handler does with it.
function makeMessage(body: unknown = job) {
  const calls: string[] = [];
  const retries: ({ delaySeconds?: number } | undefined)[] = [];
  const message: JobMessage = {
    body,
    ack: () => {
      calls.push("ack");
    },
    retry: (options) => {
      calls.push("retry");
      retries.push(options);
    },
  };
  return { message, calls, retries };
}

function makeDeps(result: DeliverMessageResult | Error, options: { requeueFails?: boolean } = {}) {
  const delivered: Job[] = [];
  const requeued: { job: Job; delaySeconds: number }[] = [];
  return {
    delivered,
    requeued,
    deps: {
      deliver: async (j: Job) => {
        delivered.push(j);
        if (result instanceof Error) throw result;
        return result;
      },
      requeue: async (j: Job, delaySeconds: number) => {
        if (options.requeueFails) throw new Error("The queue is down.");
        requeued.push({ job: j, delaySeconds });
      },
    },
  };
}

describe("parseJob", () => {
  it("accepts two valid IDs", () => {
    expect(parseJob(job)).toEqual(job);
  });

  it("drops any other field, so a job can only carry the two IDs", () => {
    expect(parseJob({ ...job, to: "person@example.org", text: "secret" })).toEqual(job);
  });

  it.each([
    ["null", null],
    ["a string", "msg_example"],
    ["a list", [job]],
    ["a number", 5],
    ["no account ID", { messageId: job.messageId }],
    ["no message ID", { accountId: job.accountId }],
    ["an account ID that is a number", { ...job, accountId: 5 }],
    ["a message ID with a slash", { ...job, messageId: "msg_a/b" }],
    ["an account ID with dots", { ...job, accountId: "../x" }],
    ["an empty message ID", { ...job, messageId: "" }],
    ["a message ID that is too long", { ...job, messageId: `msg_${"a".repeat(80)}` }],
    ["a message ID with a new line", { ...job, messageId: "msg_a\nb" }],
  ])("refuses %s", (_name, body) => {
    expect(parseJob(body)).toBeNull();
  });
});

describe("delaySecondsFor", () => {
  it.each([
    [1, 1],
    [999, 1],
    [1000, 1],
    [1001, 2],
    [1500, 2],
    [60_000, 60],
    [0, 1],
    [-5, 1],
    [Number.NaN, 1],
    [Number.POSITIVE_INFINITY, 1],
    [MAX_DELAY_SECONDS * 1000, MAX_DELAY_SECONDS],
    [MAX_DELAY_SECONDS * 1000 + 1, MAX_DELAY_SECONDS],
    [10 ** 12, MAX_DELAY_SECONDS],
  ])("%s ms is %s seconds", (ms, seconds) => {
    expect(delaySecondsFor(ms)).toBe(seconds);
  });

  it("uses the queue limit of 24 hours", () => {
    expect(MAX_DELAY_SECONDS).toBe(86_400);
  });
});

describe("handleBatch", () => {
  it("acknowledges a sent job", async () => {
    const { message, calls } = makeMessage();
    const { deps, delivered } = makeDeps({ outcome: "sent", sesMessageId: "ses-example" });
    const summary = await handleBatch([message], deps);
    expect(calls).toEqual(["ack"]);
    expect(delivered).toEqual([job]);
    expect(summary).toEqual({ sent: 1, failed: 0, skipped: 0, held: 0, invalid: 0, errors: 0 });
  });

  it("acknowledges a failed job and does not try it again", async () => {
    const { message, calls } = makeMessage();
    const { deps, requeued } = makeDeps({ outcome: "failed", code: "recipient_suppressed" });
    const summary = await handleBatch([message], deps);
    expect(calls).toEqual(["ack"]);
    expect(requeued).toHaveLength(0);
    expect(summary).toMatchObject({ failed: 1, errors: 0 });
  });

  it("acknowledges a skipped job", async () => {
    const { message, calls } = makeMessage();
    const { deps } = makeDeps({ outcome: "skipped", reason: "already_started" });
    const summary = await handleBatch([message], deps);
    expect(calls).toEqual(["ack"]);
    expect(summary).toMatchObject({ skipped: 1 });
  });

  describe("a held job", () => {
    const held: DeliverMessageResult = { outcome: "retry", reason: "rate", retryAfterMs: 2500 };

    it("sends a new job with a delay, then acknowledges the old one", async () => {
      const { message, calls, retries } = makeMessage();
      const { deps, requeued } = makeDeps(held);
      const summary = await handleBatch([message], deps);
      expect(requeued).toEqual([{ job, delaySeconds: 3 }]);
      expect(calls).toEqual(["ack"]);
      expect(retries).toHaveLength(0);
      expect(summary).toMatchObject({ held: 1, errors: 0 });
    });

    it.each([
      ["rate", 1_500, 2],
      ["stream_paused", 60_000, 60],
      ["ses_throttled", 5_000, 5],
    ] as const)("holds for %s for the wait it was given", async (reason, ms, seconds) => {
      const { message } = makeMessage();
      const { deps, requeued } = makeDeps({ outcome: "retry", reason, retryAfterMs: ms });
      await handleBatch([message], deps);
      expect(requeued[0]?.delaySeconds).toBe(seconds);
    });

    it("never uses the queue's own retry, so max_retries cannot drop a held message", async () => {
      const { message, retries, calls } = makeMessage();
      const { deps } = makeDeps(held);
      await handleBatch([message], deps);
      expect(calls).not.toContain("retry");
      expect(retries).toHaveLength(0);
    });

    it("keeps the old job and retries it after the same wait when the new job cannot be saved", async () => {
      const { message, calls, retries } = makeMessage();
      const { deps, requeued } = makeDeps(held, { requeueFails: true });
      const summary = await handleBatch([message], deps);
      expect(requeued).toHaveLength(0);
      expect(calls).toEqual(["retry"]);
      expect(retries).toEqual([{ delaySeconds: 3 }]);
      expect(summary).toMatchObject({ held: 0, errors: 1 });
    });

    it("does not acknowledge the old job before the new one is saved", async () => {
      const order: string[] = [];
      const message: JobMessage = {
        body: job,
        ack: () => order.push("ack"),
        retry: () => order.push("retry"),
      };
      await handleBatch([message], {
        deliver: async () => held,
        requeue: async () => {
          order.push("requeue");
        },
      });
      expect(order).toEqual(["requeue", "ack"]);
    });
  });

  describe("an unexpected error", () => {
    it("retries the job with the queue's own settings, and does not acknowledge it", async () => {
      const { message, calls, retries } = makeMessage();
      const { deps, requeued } = makeDeps(new Error("The database is down."));
      const summary = await handleBatch([message], deps);
      expect(calls).toEqual(["retry"]);
      expect(retries).toEqual([undefined]);
      expect(requeued).toHaveLength(0);
      expect(summary).toMatchObject({ errors: 1, sent: 0 });
    });

    it("does not put the error text in the summary", async () => {
      const { message } = makeMessage();
      const { deps } = makeDeps(new Error("secret@example.org failed"));
      const summary = await handleBatch([message], deps);
      expect(JSON.stringify(summary)).not.toContain("secret");
    });
  });

  describe("a job that is not valid", () => {
    it("acknowledges it and never calls deliver", async () => {
      const { message, calls } = makeMessage({ accountId: "../x", messageId: "msg_a" });
      const { deps, delivered } = makeDeps({ outcome: "sent", sesMessageId: "ses-example" });
      const summary = await handleBatch([message], deps);
      expect(calls).toEqual(["ack"]);
      expect(delivered).toHaveLength(0);
      expect(summary).toMatchObject({ invalid: 1, sent: 0 });
    });
  });

  describe("a batch of several jobs", () => {
    it("does each job on its own, so one error does not stop the others", async () => {
      const a = makeMessage({ ...job, messageId: "msg_a" });
      const b = makeMessage({ ...job, messageId: "msg_b" });
      const c = makeMessage({ ...job, messageId: "msg_c" });
      const bad = makeMessage("not a job");
      const requeued: Job[] = [];
      const summary = await handleBatch([a.message, bad.message, b.message, c.message], {
        deliver: async (j) => {
          if (j.messageId === "msg_b") throw new Error("boom");
          if (j.messageId === "msg_c") {
            return { outcome: "retry", reason: "rate", retryAfterMs: 1000 } as const;
          }
          return { outcome: "sent", sesMessageId: "ses-example" } as const;
        },
        requeue: async (j) => {
          requeued.push(j);
        },
      });
      expect(a.calls).toEqual(["ack"]);
      expect(bad.calls).toEqual(["ack"]);
      expect(b.calls).toEqual(["retry"]);
      expect(c.calls).toEqual(["ack"]);
      expect(requeued.map((j) => j.messageId)).toEqual(["msg_c"]);
      expect(summary).toEqual({ sent: 1, failed: 0, skipped: 0, held: 1, invalid: 1, errors: 1 });
    });

    it("handles the jobs in order, one at a time", async () => {
      const events: string[] = [];
      const messages = ["msg_1", "msg_2", "msg_3"].map(
        (messageId) => makeMessage({ ...job, messageId }).message,
      );
      await handleBatch(messages, {
        deliver: async (j) => {
          events.push(`start ${j.messageId}`);
          await new Promise((resolve) => setTimeout(resolve, 5));
          events.push(`end ${j.messageId}`);
          return { outcome: "sent", sesMessageId: "ses-example" };
        },
        requeue: async () => {},
      });
      expect(events).toEqual([
        "start msg_1",
        "end msg_1",
        "start msg_2",
        "end msg_2",
        "start msg_3",
        "end msg_3",
      ]);
    });

    it("does nothing for an empty batch", async () => {
      const { deps, delivered } = makeDeps({ outcome: "sent", sesMessageId: "ses-example" });
      expect(await handleBatch([], deps)).toEqual({
        sent: 0,
        failed: 0,
        skipped: 0,
        held: 0,
        invalid: 0,
        errors: 0,
      });
      expect(delivered).toHaveLength(0);
    });
  });
});
