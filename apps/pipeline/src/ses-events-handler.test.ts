import type { RecordEmailEventResult, SesEventJob } from "@altsend/core";
import { describe, expect, it } from "vitest";
import type { JobMessage } from "./queue-handler.js";
import { type EventDeps, handleEventBatch } from "./ses-events-handler.js";

const job: SesEventJob = {
  messageId: "msg_abcdefghijklmnopqrstuvwx",
  type: "hard_bounce",
  sourceEventId: "ses:hard_bounce:msg_abcdefghijklmnopqrstuvwx",
  occurredAt: "2026-12-23T12:00:00Z",
};

const saved: RecordEmailEventResult = { ok: true, eventId: "evt_example", duplicate: false };

function makeMessage(body: unknown) {
  const calls: string[] = [];
  const retryArgs: unknown[][] = [];
  const message: JobMessage = {
    body,
    ack: () => {
      calls.push("ack");
    },
    retry: (...args: unknown[]) => {
      calls.push("retry");
      retryArgs.push(args);
    },
  };
  return { message, calls, retryArgs };
}

function makeDeps(answer: (job: SesEventJob) => Promise<RecordEmailEventResult>) {
  const recorded: SesEventJob[] = [];
  const deps: EventDeps = {
    record: async (given) => {
      recorded.push(given);
      return answer(given);
    },
  };
  return { deps, recorded };
}

describe("handleEventBatch", () => {
  it("saves a valid job and acknowledges it", async () => {
    const { deps, recorded } = makeDeps(async () => saved);
    const one = makeMessage(job);
    const summary = await handleEventBatch([one.message], deps);
    expect(recorded).toEqual([job]);
    expect(one.calls).toEqual(["ack"]);
    expect(summary).toEqual({
      recorded: 1,
      duplicate: 0,
      unknownMessage: 0,
      invalid: 0,
      errors: 0,
    });
  });

  it("acknowledges news that was saved before, and counts it as a repeat", async () => {
    const { deps } = makeDeps(async () => ({ ...saved, duplicate: true }));
    const one = makeMessage(job);
    const summary = await handleEventBatch([one.message], deps);
    expect(one.calls).toEqual(["ack"]);
    expect(summary).toEqual({
      recorded: 0,
      duplicate: 1,
      unknownMessage: 0,
      invalid: 0,
      errors: 0,
    });
  });

  it("drops news for a message that we do not know, and counts it", async () => {
    const { deps } = makeDeps(async () => ({
      ok: false,
      error: { code: "message_not_found", message: "We have no message with this ID." },
    }));
    const one = makeMessage(job);
    const summary = await handleEventBatch([one.message], deps);
    expect(one.calls).toEqual(["ack"]);
    expect(summary.unknownMessage).toBe(1);
    expect(summary.errors).toBe(0);
  });

  it("drops news that the save refuses as not valid, and counts it", async () => {
    const { deps } = makeDeps(async () => ({
      ok: false,
      error: { code: "invalid_event", message: "The event is not valid." },
    }));
    const one = makeMessage(job);
    const summary = await handleEventBatch([one.message], deps);
    expect(one.calls).toEqual(["ack"]);
    expect(summary.invalid).toBe(1);
  });

  it.each([
    ["null", null],
    ["text", "hello"],
    ["a number", 5],
    ["a list", [job]],
    ["an empty object", {}],
    ["a job with a bad type", { ...job, type: "open" }],
    ["a job with a bad ID", { ...job, messageId: "msg-bad" }],
    ["a job with a bad time", { ...job, occurredAt: "yesterday" }],
    ["a transactional send job", { accountId: "acc_example", messageId: "msg_abc" }],
  ])("drops %s without saving anything", async (_name, body) => {
    const { deps, recorded } = makeDeps(async () => saved);
    const one = makeMessage(body);
    const summary = await handleEventBatch([one.message], deps);
    expect(recorded).toEqual([]);
    expect(one.calls).toEqual(["ack"]);
    expect(summary.invalid).toBe(1);
  });

  it("retries a job when the save throws, with no delay, and does not acknowledge it", async () => {
    const { deps } = makeDeps(async () => {
      throw new Error("The database is down.");
    });
    const one = makeMessage(job);
    const summary = await handleEventBatch([one.message], deps);
    expect(one.calls).toEqual(["retry"]);
    expect(one.retryArgs).toEqual([[]]);
    expect(summary.errors).toBe(1);
    expect(summary.recorded).toBe(0);
  });

  it("goes on with the next job after one fails", async () => {
    let calls = 0;
    const { deps, recorded } = makeDeps(async () => {
      calls += 1;
      if (calls === 1) throw new Error("The database is down.");
      return saved;
    });
    const first = makeMessage(job);
    const second = makeMessage({ ...job, sourceEventId: "ses:hard_bounce:other" });
    const summary = await handleEventBatch([first.message, second.message], deps);
    expect(first.calls).toEqual(["retry"]);
    expect(second.calls).toEqual(["ack"]);
    expect(recorded).toHaveLength(2);
    expect(summary).toEqual({
      recorded: 1,
      duplicate: 0,
      unknownMessage: 0,
      invalid: 0,
      errors: 1,
    });
  });

  it("runs one job at a time, in order", async () => {
    const order: string[] = [];
    const deps: EventDeps = {
      record: async (given) => {
        order.push(`start ${given.sourceEventId}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`end ${given.sourceEventId}`);
        return saved;
      },
    };
    const a = makeMessage({ ...job, sourceEventId: "a" });
    const b = makeMessage({ ...job, sourceEventId: "b" });
    await handleEventBatch([a.message, b.message], deps);
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("counts a mixed batch, and acknowledges or retries each job once", async () => {
    const answers: Record<string, () => Promise<RecordEmailEventResult>> = {
      saved: async () => saved,
      repeat: async () => ({ ...saved, duplicate: true }),
      unknown: async () => ({ ok: false, error: { code: "message_not_found", message: "No." } }),
      down: async () => {
        throw new Error("The database is down.");
      },
    };
    const { deps } = makeDeps(async (given) => {
      const answer = answers[given.sourceEventId];
      if (answer === undefined) throw new Error("Test setup: no answer for this job.");
      return answer();
    });
    const batch = [
      makeMessage({ ...job, sourceEventId: "saved" }),
      makeMessage({ ...job, sourceEventId: "repeat" }),
      makeMessage({ ...job, sourceEventId: "unknown" }),
      makeMessage({ ...job, sourceEventId: "down" }),
      makeMessage("not a job"),
    ];
    const summary = await handleEventBatch(
      batch.map((entry) => entry.message),
      deps,
    );
    expect(summary).toEqual({
      recorded: 1,
      duplicate: 1,
      unknownMessage: 1,
      invalid: 1,
      errors: 1,
    });
    expect(batch.map((entry) => entry.calls)).toEqual([
      ["ack"],
      ["ack"],
      ["ack"],
      ["retry"],
      ["ack"],
    ]);
  });

  it("does nothing for an empty batch", async () => {
    const { deps, recorded } = makeDeps(async () => saved);
    expect(await handleEventBatch([], deps)).toEqual({
      recorded: 0,
      duplicate: 0,
      unknownMessage: 0,
      invalid: 0,
      errors: 0,
    });
    expect(recorded).toEqual([]);
  });

  it("puts no message ID in the counts", async () => {
    const { deps } = makeDeps(async () => saved);
    const summary = await handleEventBatch([makeMessage(job).message], deps);
    expect(JSON.stringify(summary)).not.toContain(job.messageId);
  });
});
