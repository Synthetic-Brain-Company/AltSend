import type { QueuedMessage } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { QUEUE_BATCH_LIMIT, runSweep, type SweepDeps } from "./sweep.js";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const jobs = (count: number): QueuedMessage[] =>
  Array.from({ length: count }, (_, i) => ({ accountId: "acc_example", messageId: `msg_${i}` }));

type Calls = string[];

function makeDeps(found: QueuedMessage[], overrides: Partial<SweepDeps> = {}) {
  const calls: Calls = [];
  const finds: { olderThan: Date; limit: number }[] = [];
  const enqueued: QueuedMessage[][] = [];
  const marked: { jobs: QueuedMessage[]; at: Date }[] = [];
  const failedStuckInputs: { olderThan: Date; limit: number }[] = [];
  const deps: SweepDeps = {
    now: () => NOW,
    failStuck: async (input) => {
      failedStuckInputs.push(input);
      return [];
    },
    find: async (input) => {
      finds.push(input);
      return found;
    },
    enqueue: async (list) => {
      calls.push(`enqueue ${list.length}`);
      enqueued.push(list);
    },
    mark: async (list, at) => {
      calls.push(`mark ${list.length}`);
      marked.push({ jobs: list, at });
    },
    ...overrides,
  };
  return { deps, calls, finds, enqueued, marked, failedStuckInputs };
}

const config = { minAgeMs: 900_000, batchSize: 500, stuckClaimMinAgeMs: 1_800_000 };

describe("runSweep", () => {
  it("asks for messages older than now minus the age, up to the batch size", async () => {
    const fakes = makeDeps([]);
    await runSweep(fakes.deps, config);
    expect(fakes.finds).toEqual([{ olderThan: new Date("2026-12-23T11:45:00.000Z"), limit: 500 }]);
  });

  it("does nothing when nothing is stale", async () => {
    const fakes = makeDeps([]);
    expect(await runSweep(fakes.deps, config)).toEqual({ failedStuck: 0, found: 0, queued: 0 });
    expect(fakes.calls).toEqual([]);
  });

  it("queues each message, then stamps it with the time the run started", async () => {
    const found = jobs(3);
    const fakes = makeDeps(found);
    expect(await runSweep(fakes.deps, config)).toEqual({ failedStuck: 0, found: 3, queued: 3 });
    expect(fakes.enqueued).toEqual([found]);
    expect(fakes.marked).toEqual([{ jobs: found, at: NOW }]);
  });

  it("queues before it stamps, never the other way, for each chunk", async () => {
    const fakes = makeDeps(jobs(250));
    await runSweep(fakes.deps, config);
    expect(fakes.calls).toEqual([
      "enqueue 100",
      "mark 100",
      "enqueue 100",
      "mark 100",
      "enqueue 50",
      "mark 50",
    ]);
  });

  it("splits at the queue's limit of one hundred, and loses no message", async () => {
    expect(QUEUE_BATCH_LIMIT).toBe(100);
    const found = jobs(101);
    const fakes = makeDeps(found);
    const summary = await runSweep(fakes.deps, config);
    expect(summary).toEqual({ failedStuck: 0, found: 101, queued: 101 });
    expect(fakes.enqueued.map((chunk) => chunk.length)).toEqual([100, 1]);
    expect(fakes.enqueued.flat()).toEqual(found);
    expect(fakes.marked.flatMap((entry) => entry.jobs)).toEqual(found);
  });

  it("sends exactly one chunk for exactly one hundred", async () => {
    const fakes = makeDeps(jobs(100));
    await runSweep(fakes.deps, config);
    expect(fakes.enqueued.map((chunk) => chunk.length)).toEqual([100]);
  });

  it("does not stamp a chunk the queue refused, and stops there", async () => {
    let calls = 0;
    const fakes = makeDeps(jobs(250), {
      enqueue: async () => {
        calls += 1;
        if (calls === 2) throw new Error("The queue is down.");
      },
    });
    await expect(runSweep(fakes.deps, config)).rejects.toThrow("The queue is down.");
    // The first chunk is stamped. The second is not, so the next run tries it again. The third
    // was never tried.
    expect(fakes.marked.map((entry) => entry.jobs.length)).toEqual([100]);
    expect(calls).toBe(2);
  });

  it("stops and throws when the stamp fails, so the next run can try again", async () => {
    const fakes = makeDeps(jobs(250), {
      mark: async () => {
        throw new Error("The database is down.");
      },
    });
    await expect(runSweep(fakes.deps, config)).rejects.toThrow("The database is down.");
    expect(fakes.enqueued).toHaveLength(1);
  });

  it("throws when the search fails, and queues nothing", async () => {
    const fakes = makeDeps([], {
      find: async () => {
        throw new Error("The database is down.");
      },
    });
    await expect(runSweep(fakes.deps, config)).rejects.toThrow("The database is down.");
    expect(fakes.calls).toEqual([]);
  });

  it("reads the clock once, so every chunk gets the same stamp", async () => {
    let reads = 0;
    const fakes = makeDeps(jobs(250), {
      now: () => {
        reads += 1;
        return new Date(NOW.getTime() + reads * 1000);
      },
    });
    await runSweep(fakes.deps, config);
    expect(reads).toBe(1);
    expect(new Set(fakes.marked.map((entry) => entry.at.getTime())).size).toBe(1);
  });

  describe("the claims nobody finished", () => {
    it("asks for claims older than now minus its own age, up to the batch size", async () => {
      const fakes = makeDeps([]);
      await runSweep(fakes.deps, config);
      // 30 minutes, not the 15 minutes of the other search.
      expect(fakes.failedStuckInputs).toEqual([
        { olderThan: new Date("2026-12-23T11:30:00.000Z"), limit: 500 },
      ]);
    });

    it("counts the messages it failed", async () => {
      const fakes = makeDeps(jobs(2), { failStuck: async () => jobs(7) });
      expect(await runSweep(fakes.deps, config)).toEqual({
        failedStuck: 7,
        found: 2,
        queued: 2,
      });
    });

    it("does this first, so a queue that is down cannot stop it", async () => {
      const order: string[] = [];
      const fakes = makeDeps(jobs(1), {
        failStuck: async () => {
          order.push("failStuck");
          return [];
        },
        find: async () => {
          order.push("find");
          return jobs(1);
        },
        enqueue: async () => {
          order.push("enqueue");
          throw new Error("The queue is down.");
        },
      });
      await expect(runSweep(fakes.deps, config)).rejects.toThrow("The queue is down.");
      expect(order).toEqual(["failStuck", "find", "enqueue"]);
    });

    it("throws when it cannot fail the claims, and queues nothing", async () => {
      const fakes = makeDeps(jobs(3), {
        failStuck: async () => {
          throw new Error("The database is down.");
        },
      });
      await expect(runSweep(fakes.deps, config)).rejects.toThrow("The database is down.");
      expect(fakes.finds).toEqual([]);
      expect(fakes.calls).toEqual([]);
    });
  });
});
