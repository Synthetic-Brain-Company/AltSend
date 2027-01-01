import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// How marketing shares the send rate and the day, in the real rate-limiter Durable Object (D-147):
// reserved slots, so transactional goes first, and a daily cap for each account. The Worker
// settings are the same for every test, so each test swaps the settings on one limiter object,
// inside its own Durable Object, and runs the real `trySlot` with them.

let counter = 0;
const freshLimiter = () => env.SEND_LIMITER.getByName(`share-limiter-${++counter}`);

// A very slow refill, so nothing comes back during a test. A burst of 5. No cap for the day.
const SLOW = { SES_RATE_PER_SECOND: "0.001", SES_BURST: "5", MARKETING_DAILY_CAP: "none" };

type Step = readonly ["marketing" | "transactional", string?];

// Runs the steps in order on one limiter and gives each answer as "allowed" or the reason, or the
// message of an error. Then gives what the limiter saved.
function run(settings: Record<string, string>, steps: readonly Step[]) {
  return runInDurableObject(freshLimiter(), async (instance, state) => {
    Reflect.set(instance, "env", settings);
    const answers: string[] = [];
    for (const [stream, accountId] of steps) {
      answers.push(
        await instance.trySlot(stream, accountId).then(
          (answer) => (answer.allowed ? "allowed" : answer.reason),
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        ),
      );
    }
    const saved = Object.fromEntries(await state.storage.list());
    return { answers, saved };
  });
}

const many = (count: number, step: Step): Step[] => Array.from({ length: count }, () => step);

describe("reserved slots: transactional goes first", () => {
  it("holds marketing at the reserve, and still gives the reserved slots to transactional", async () => {
    const { answers } = await run({ ...SLOW, MARKETING_RESERVED_SLOTS: "2" }, [
      ...many(5, ["marketing"]),
      ...many(3, ["transactional"]),
    ]);
    expect(answers).toEqual([
      "allowed",
      "allowed",
      "allowed",
      "rate",
      "rate",
      "allowed",
      "allowed",
      "rate",
    ]);
  });

  it("does not hold marketing when no reserve is set", async () => {
    const { answers } = await run(SLOW, many(6, ["marketing"]));
    expect(answers).toEqual(["allowed", "allowed", "allowed", "allowed", "allowed", "rate"]);
  });

  it("gives a transactional send the last slot even when marketing took all it may", async () => {
    const { answers } = await run({ ...SLOW, MARKETING_RESERVED_SLOTS: "4" }, [
      ["marketing"],
      ["marketing"],
      ["transactional"],
      ["transactional"],
      ["transactional"],
      ["transactional"],
      ["transactional"],
    ]);
    // Marketing may take 1 of 5 slots. The next one is held. Transactional gets the 4 left.
    expect(answers).toEqual([
      "allowed",
      "rate",
      "allowed",
      "allowed",
      "allowed",
      "allowed",
      "rate",
    ]);
  });

  it("does not save a held marketing send", async () => {
    const { answers, saved } = await run({ ...SLOW, MARKETING_RESERVED_SLOTS: "4" }, [
      ["marketing"],
      ["marketing"],
    ]);
    expect(answers).toEqual(["allowed", "rate"]);
    expect(saved.state).toMatchObject({ marketingSentToday: 1 });
  });
});

describe("a daily cap for each account", () => {
  const SETTINGS = { ...SLOW, MARKETING_ACCOUNT_DAILY_CAP: "2" };
  const day = () => new Date().toISOString().slice(0, 10);

  it("holds an account at its cap and leaves another account alone", async () => {
    const { answers } = await run(SETTINGS, [
      ["marketing", "acc_a"],
      ["marketing", "acc_a"],
      ["marketing", "acc_a"],
      ["marketing", "acc_b"],
    ]);
    expect(answers).toEqual(["allowed", "allowed", "marketing_account_cap", "allowed"]);
  });

  it("never holds a transactional send, and a transactional send is not counted", async () => {
    const { answers, saved } = await run(SETTINGS, [
      ["marketing", "acc_a"],
      ["marketing", "acc_a"],
      ["marketing", "acc_a"],
      ["transactional", "acc_a"],
      ["transactional"],
    ]);
    expect(answers).toEqual(["allowed", "allowed", "marketing_account_cap", "allowed", "allowed"]);
    expect(saved["account:acc_a"]).toEqual({ day: day(), sentToday: 2 });
    expect(Object.keys(saved).filter((key) => key.startsWith("account:"))).toEqual([
      "account:acc_a",
    ]);
  });

  it("waits until the next UTC midnight", async () => {
    const wait = await runInDurableObject(freshLimiter(), async (instance) => {
      Reflect.set(instance, "env", { ...SETTINGS, MARKETING_ACCOUNT_DAILY_CAP: "0" });
      return instance.trySlot("marketing", "acc_a");
    });
    expect(wait).toMatchObject({ allowed: false, reason: "marketing_account_cap" });
    if (!wait.allowed) {
      expect(wait.retryAfterMs).toBeGreaterThan(0);
      expect(wait.retryAfterMs).toBeLessThanOrEqual(86_400_000);
    }
  });

  it("counts from 0 on a new day", async () => {
    const limiter = freshLimiter();
    const answer = await runInDurableObject(limiter, async (instance, state) => {
      Reflect.set(instance, "env", SETTINGS);
      await state.storage.put("account:acc_a", { day: "2020-01-01", sentToday: 2 });
      const allowed = await instance.trySlot("marketing", "acc_a");
      return { allowed, saved: await state.storage.get("account:acc_a") };
    });
    expect(answer.allowed).toEqual({ allowed: true });
    expect(answer.saved).toEqual({ day: day(), sentToday: 1 });
  });

  it("does not count a send that the rate held", async () => {
    const { answers, saved } = await run(
      { ...SETTINGS, MARKETING_ACCOUNT_DAILY_CAP: "5", SES_BURST: "1" },
      [
        ["marketing", "acc_a"],
        ["marketing", "acc_a"],
      ],
    );
    expect(answers).toEqual(["allowed", "rate"]);
    expect(saved["account:acc_a"]).toEqual({ day: day(), sentToday: 1 });
  });

  it("does not count a send that the cap of the day held", async () => {
    const { answers, saved } = await run(
      { ...SETTINGS, MARKETING_ACCOUNT_DAILY_CAP: "5", MARKETING_DAILY_CAP: "1" },
      [
        ["marketing", "acc_a"],
        ["marketing", "acc_a"],
      ],
    );
    expect(answers).toEqual(["allowed", "marketing_daily_cap"]);
    expect(saved["account:acc_a"]).toEqual({ day: day(), sentToday: 1 });
  });

  it("saves the count and the slot together", async () => {
    const { saved } = await run(SETTINGS, [["marketing", "acc_a"]]);
    expect(saved.state).toMatchObject({ marketingSentToday: 1 });
    expect(saved["account:acc_a"]).toEqual({ day: day(), sentToday: 1 });
  });

  it("saves and counts nothing for an account when no cap is set", async () => {
    const { answers, saved } = await run(SLOW, [["marketing", "acc_a"], ["marketing"]]);
    expect(answers).toEqual(["allowed", "allowed"]);
    expect(Object.keys(saved)).toEqual(["state"]);
  });

  it("stops a marketing send that does not name its account, when a cap is set", async () => {
    const { answers } = await run(SETTINGS, [["marketing"], ["marketing", ""]]);
    expect(answers).toEqual([
      "A marketing send must name its account when the account cap is set.",
      "A marketing send must name its account when the account cap is set.",
    ]);
  });
});

describe("a mistake in these settings never stops transactional mail", () => {
  it.each([
    { MARKETING_RESERVED_SLOTS: "lots" },
    { MARKETING_RESERVED_SLOTS: "5" },
    { MARKETING_ACCOUNT_DAILY_CAP: "-3" },
    { MARKETING_ACCOUNT_DAILY_CAP: "many" },
  ])("sends transactional with the setting %j, and stops marketing", async (bad) => {
    const { answers } = await run({ ...SLOW, ...bad }, [
      ["transactional"],
      ["transactional", "acc_a"],
      ["marketing", "acc_a"],
    ]);
    expect(answers.slice(0, 2)).toEqual(["allowed", "allowed"]);
    expect(answers[2]).not.toBe("allowed");
    expect(answers[2]).toMatch(/MARKETING_|marketingReservedSlots/);
  });
});
