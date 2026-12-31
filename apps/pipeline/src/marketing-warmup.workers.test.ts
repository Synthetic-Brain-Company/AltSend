import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The warm-up schedule in the real rate-limiter Durable Object (D-132). The Worker settings are
// the same for every test, so each test swaps the settings on one limiter object, inside its own
// Durable Object, and runs the real `trySlot` with them.

let counter = 0;
const freshLimiter = () => env.SEND_LIMITER.getByName(`warmup-limiter-${++counter}`);

const today = () => new Date().toISOString().slice(0, 10);
const daysFromToday = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const FAST = { SES_RATE_PER_SECOND: "1000", SES_BURST: "1000", MARKETING_DAILY_CAP: "none" };

// Asks for `howMany` slots of one stream with the given settings. Gives each answer, or the
// message of an error.
function ask(
  settings: Record<string, string>,
  stream: "marketing" | "transactional",
  howMany: number,
) {
  const limiter = freshLimiter();
  return runInDurableObject(limiter, async (instance) => {
    Reflect.set(instance, "env", settings);
    const answers: string[] = [];
    for (let i = 0; i < howMany; i++) {
      answers.push(
        await instance.trySlot(stream).then(
          (answer) => (answer.allowed ? "allowed" : answer.reason),
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        ),
      );
    }
    return answers;
  });
}

describe("the warm-up schedule in the limiter", () => {
  it("holds marketing at the number of the first day, and then waits for the next day", async () => {
    const answers = await ask(
      { ...FAST, MARKETING_WARMUP_START: today(), MARKETING_WARMUP_DAILY_CAPS: "3,100" },
      "marketing",
      6,
    );
    expect(answers).toEqual([
      "allowed",
      "allowed",
      "allowed",
      "marketing_daily_cap",
      "marketing_daily_cap",
      "marketing_daily_cap",
    ]);
  });

  it("uses a later day of the schedule when the start day was earlier", async () => {
    const answers = await ask(
      { ...FAST, MARKETING_WARMUP_START: daysFromToday(-1), MARKETING_WARMUP_DAILY_CAPS: "1,2,50" },
      "marketing",
      4,
    );
    expect(answers).toEqual(["allowed", "allowed", "marketing_daily_cap", "marketing_daily_cap"]);
  });

  it("holds the first number before the start day", async () => {
    const answers = await ask(
      { ...FAST, MARKETING_WARMUP_START: daysFromToday(10), MARKETING_WARMUP_DAILY_CAPS: "2,50" },
      "marketing",
      4,
    );
    expect(answers).toEqual(["allowed", "allowed", "marketing_daily_cap", "marketing_daily_cap"]);
  });

  it("is over after the last day, and then only the steady cap holds", async () => {
    const over = { MARKETING_WARMUP_START: daysFromToday(-5), MARKETING_WARMUP_DAILY_CAPS: "1,2" };
    expect(await ask({ ...FAST, ...over }, "marketing", 6)).toEqual(Array(6).fill("allowed"));
    expect(await ask({ ...FAST, ...over, MARKETING_DAILY_CAP: "2" }, "marketing", 4)).toEqual([
      "allowed",
      "allowed",
      "marketing_daily_cap",
      "marketing_daily_cap",
    ]);
  });

  it("takes the lower of the day and the steady cap", async () => {
    const answers = await ask(
      {
        ...FAST,
        MARKETING_DAILY_CAP: "2",
        MARKETING_WARMUP_START: today(),
        MARKETING_WARMUP_DAILY_CAPS: "10",
      },
      "marketing",
      4,
    );
    expect(answers).toEqual(["allowed", "allowed", "marketing_daily_cap", "marketing_daily_cap"]);
  });

  it("has no schedule when the settings are not set: only the steady cap holds", async () => {
    expect(await ask({ ...FAST, MARKETING_DAILY_CAP: "2" }, "marketing", 3)).toEqual([
      "allowed",
      "allowed",
      "marketing_daily_cap",
    ]);
  });

  it("never holds transactional mail, even on a day of 0 and with a spent day", async () => {
    const settings = { ...FAST, MARKETING_WARMUP_START: today(), MARKETING_WARMUP_DAILY_CAPS: "0" };
    expect(await ask(settings, "transactional", 20)).toEqual(Array(20).fill("allowed"));
    expect(await ask(settings, "marketing", 1)).toEqual(["marketing_daily_cap"]);
  });

  describe("a bad schedule", () => {
    const bad = { ...FAST, MARKETING_WARMUP_START: "someday", MARKETING_WARMUP_DAILY_CAPS: "5" };

    it("stops marketing and names the setting", async () => {
      const [message] = await ask(bad, "marketing", 1);
      expect(message).toMatch(/MARKETING_WARMUP_START must be a day/);
    });

    it("never stops a transactional send, which does not read the schedule", async () => {
      expect(await ask(bad, "transactional", 3)).toEqual(Array(3).fill("allowed"));
      expect(await ask({ ...FAST, MARKETING_WARMUP_START: today() }, "transactional", 2)).toEqual([
        "allowed",
        "allowed",
      ]);
    });

    it("stops marketing when only one of the two settings is set", async () => {
      const [message] = await ask({ ...FAST, MARKETING_WARMUP_DAILY_CAPS: "5" }, "marketing", 1);
      expect(message).toMatch(/MARKETING_WARMUP_START is not set/);
    });
  });
});
