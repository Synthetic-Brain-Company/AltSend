import type { ActiveStream } from "@altsend/core";
import { DEFAULT_AUTO_PAUSE_RATES, DEFAULT_AUTO_PAUSE_SAMPLES } from "@altsend/safeguards";
import { describe, expect, it, vi } from "vitest";
import {
  AUTO_PAUSE_RULES,
  type AutoPauseDeps,
  type AutoPauseSummary,
  reportAutoPause,
  runAutoPause,
} from "./auto-pause.js";

const NOW = new Date("2026-12-25T12:00:00.000Z");
const config = { lookbackMs: 900_000 };

const stream = (
  accountId: string,
  name: ActiveStream["stream"] = "transactional",
): ActiveStream => ({
  accountId,
  stream: name,
});

type Check = AutoPauseDeps["check"];

// `answers` gives the result for each stream, by "account/stream". A function throws or returns.
function makeDeps(
  found: ActiveStream[],
  answers: Record<string, Awaited<ReturnType<Check>> | (() => never)> = {},
) {
  const finds: { since: Date }[] = [];
  const checks: { accountId: string; stream: string; now: Date }[] = [];
  const deps: AutoPauseDeps = {
    now: () => NOW,
    find: async (input) => {
      finds.push(input);
      return found;
    },
    check: async (input) => {
      checks.push(input);
      const answer = answers[`${input.accountId}/${input.stream}`];
      if (typeof answer === "function") return answer();
      return answer ?? { pause: null };
    },
  };
  return { deps, finds, checks };
}

describe("runAutoPause", () => {
  it("looks for streams with news since now minus the lookback", async () => {
    const fakes = makeDeps([]);
    await runAutoPause(fakes.deps, config);
    expect(fakes.finds).toEqual([{ since: new Date("2026-12-25T11:45:00.000Z") }]);
  });

  it("does nothing when no stream has news", async () => {
    const fakes = makeDeps([]);
    expect(await runAutoPause(fakes.deps, config)).toEqual({
      checked: 0,
      newlyPaused: 0,
      alreadyPaused: 0,
      failures: [],
    });
    expect(fakes.checks).toEqual([]);
  });

  it("checks each stream, with the time the run started", async () => {
    const fakes = makeDeps([stream("acc_a"), stream("acc_a", "marketing"), stream("acc_b")]);
    await runAutoPause(fakes.deps, config);
    expect(fakes.checks).toEqual([
      { accountId: "acc_a", stream: "transactional", now: NOW },
      { accountId: "acc_a", stream: "marketing", now: NOW },
      { accountId: "acc_b", stream: "transactional", now: NOW },
    ]);
  });

  it("counts a stream that was paused by this run, one that already was, and one that is fine", async () => {
    const fakes = makeDeps([stream("acc_new"), stream("acc_old"), stream("acc_fine")], {
      "acc_new/transactional": { pause: { pauseId: "pau_1", alreadyPaused: false } },
      "acc_old/transactional": { pause: { pauseId: "pau_2", alreadyPaused: true } },
    });
    expect(await runAutoPause(fakes.deps, config)).toEqual({
      checked: 3,
      newlyPaused: 1,
      alreadyPaused: 1,
      failures: [],
    });
  });

  describe("when a check fails", () => {
    const boom = () => {
      throw new TypeError("Could not read mail for reader@example.org");
    };

    it("goes on to the next streams, and lists the failure by IDs", async () => {
      const fakes = makeDeps([stream("acc_a"), stream("acc_bad"), stream("acc_c")], {
        "acc_bad/transactional": boom,
        "acc_c/transactional": { pause: { pauseId: "pau_3", alreadyPaused: false } },
      });
      const summary = await runAutoPause(fakes.deps, config);
      expect(fakes.checks.map((call) => call.accountId)).toEqual(["acc_a", "acc_bad", "acc_c"]);
      expect(summary).toEqual({
        checked: 2,
        newlyPaused: 1,
        alreadyPaused: 0,
        failures: [{ accountId: "acc_bad", stream: "transactional", error: "TypeError" }],
      });
    });

    it("shows the name of the error and never its text", async () => {
      const fakes = makeDeps([stream("acc_bad")], { "acc_bad/transactional": boom });
      const summary = await runAutoPause(fakes.deps, config);
      expect(JSON.stringify(summary)).not.toContain("reader@example.org");
      expect(JSON.stringify(summary)).not.toContain("Could not read");
    });

    it("names an error that is not an Error object as unknown", async () => {
      const fakes = makeDeps([stream("acc_bad")], {
        "acc_bad/transactional": () => {
          throw "plain text with reader@example.org";
        },
      });
      const summary = await runAutoPause(fakes.deps, config);
      expect(summary.failures).toEqual([
        { accountId: "acc_bad", stream: "transactional", error: "UnknownError" },
      ]);
    });

    it("does not stop the other stream of the same account", async () => {
      const fakes = makeDeps([stream("acc_a", "marketing"), stream("acc_a", "transactional")], {
        "acc_a/marketing": boom,
        "acc_a/transactional": { pause: { pauseId: "pau_4", alreadyPaused: false } },
      });
      const summary = await runAutoPause(fakes.deps, config);
      expect(summary.newlyPaused).toBe(1);
      expect(summary.failures).toEqual([
        { accountId: "acc_a", stream: "marketing", error: "TypeError" },
      ]);
    });

    it("stops when it cannot find the streams, and checks none", async () => {
      const fakes = makeDeps([]);
      fakes.deps.find = async () => {
        throw new Error("The database is down.");
      };
      await expect(runAutoPause(fakes.deps, config)).rejects.toThrow("The database is down.");
      expect(fakes.checks).toEqual([]);
    });
  });
});

describe("AUTO_PAUSE_RULES", () => {
  it("are the rates of CLAUDE.md: 4% bounces for a send, 0.08% complaints", () => {
    expect(AUTO_PAUSE_RULES.maxBounceRatePerSend).toBe(0.04);
    expect(AUTO_PAUSE_RULES.maxComplaintRate).toBe(0.0008);
  });

  it("are the sample sizes Mridu chose (D-018): 1,000, 200 and the latest 500", () => {
    expect(AUTO_PAUSE_RULES.minSample).toBe(1000);
    expect(AUTO_PAUSE_RULES.minBounceSample).toBe(200);
    expect(AUTO_PAUSE_RULES.bounceWindow).toBe(500);
  });

  it("are exactly the numbers in packages/safeguards, and nothing else", () => {
    expect(AUTO_PAUSE_RULES).toEqual({
      ...DEFAULT_AUTO_PAUSE_RATES,
      ...DEFAULT_AUTO_PAUSE_SAMPLES,
    });
  });
});

describe("reportAutoPause", () => {
  const summary = (overrides: Partial<AutoPauseSummary> = {}): AutoPauseSummary => ({
    checked: 3,
    newlyPaused: 1,
    alreadyPaused: 1,
    failures: [],
    ...overrides,
  });

  function run(value: AutoPauseSummary) {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let thrown: unknown;
    try {
      reportAutoPause(value);
    } catch (error) {
      thrown = error;
    }
    const lines = log.mock.calls.map((call) => JSON.parse(String(call[0])));
    log.mockRestore();
    return { lines, thrown };
  }

  it("writes one line of counts, and does not fail, when every stream was checked", () => {
    const { lines, thrown } = run(summary());
    expect(thrown).toBeUndefined();
    expect(lines).toEqual([
      { event: "auto_pause", checked: 3, newlyPaused: 1, alreadyPaused: 1, failed: 0 },
    ]);
  });

  it("names each failed stream by its IDs and the error name, one line each", () => {
    const { lines } = run(
      summary({
        failures: [
          { accountId: "acc_a", stream: "transactional", error: "PostgresError" },
          { accountId: "acc_b", stream: "marketing", error: "TypeError" },
        ],
      }),
    );
    expect(lines).toEqual([
      { event: "auto_pause", checked: 3, newlyPaused: 1, alreadyPaused: 1, failed: 2 },
      {
        event: "auto_pause_failed",
        accountId: "acc_a",
        stream: "transactional",
        error: "PostgresError",
      },
      { event: "auto_pause_failed", accountId: "acc_b", stream: "marketing", error: "TypeError" },
    ]);
  });

  it("fails the run after a failed stream, and says how many of how many", () => {
    const { thrown } = run(
      summary({
        checked: 2,
        failures: [{ accountId: "acc_a", stream: "transactional", error: "TypeError" }],
      }),
    );
    expect(thrown).toBeInstanceOf(Error);
    expect(String((thrown as Error).message)).toBe(
      "The auto-pause check failed for 1 of 3 streams. See the log lines named auto_pause_failed.",
    );
  });

  it("still writes the lines before it fails the run", () => {
    const { lines, thrown } = run(
      summary({ failures: [{ accountId: "acc_a", stream: "marketing", error: "TypeError" }] }),
    );
    expect(thrown).toBeDefined();
    expect(lines.map((line) => line.event)).toEqual(["auto_pause", "auto_pause_failed"]);
  });
});
