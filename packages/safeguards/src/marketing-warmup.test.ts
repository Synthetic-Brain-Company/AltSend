import { describe, expect, it } from "vitest";
import {
  assertSendLimiterConfig,
  initialSendLimiterState,
  marketingCapForDay,
  type SendLimiterConfig,
  trySendSlot,
} from "./send-limiter.js";

// The warm-up schedule of the marketing stream (D-132). The rules are pure, so the tests give the
// time and read the answer. A fast rate and a big burst keep the send rate out of the way.
const day = (text: string) => Date.parse(`${text}T12:00:00.000Z`);

const base: SendLimiterConfig = {
  ratePerSecond: 1000,
  burst: 1000,
  marketingDailyCap: null,
  marketingWarmUp: { startDay: "2026-12-22", dailyCaps: [2, 4, 6] },
};

describe("marketingCapForDay", () => {
  it("gives the number of each day, from the start day", () => {
    expect(marketingCapForDay(base, "2026-12-22")).toBe(2);
    expect(marketingCapForDay(base, "2026-12-23")).toBe(4);
    expect(marketingCapForDay(base, "2026-12-24")).toBe(6);
  });

  it("gives the first number before the start day, so an early start is never faster", () => {
    expect(marketingCapForDay(base, "2026-12-21")).toBe(2);
    expect(marketingCapForDay(base, "2020-01-01")).toBe(2);
  });

  it("is over after the last day: only the steady cap holds, or no cap", () => {
    expect(marketingCapForDay(base, "2026-12-25")).toBeNull();
    expect(marketingCapForDay({ ...base, marketingDailyCap: 50 }, "2026-12-25")).toBe(50);
    expect(marketingCapForDay({ ...base, marketingDailyCap: 50 }, "2030-01-01")).toBe(50);
  });

  it("takes the lower of the day and the steady cap", () => {
    const capped = { ...base, marketingDailyCap: 3 };
    expect(marketingCapForDay(capped, "2026-12-22")).toBe(2);
    expect(marketingCapForDay(capped, "2026-12-23")).toBe(3);
    expect(marketingCapForDay(capped, "2026-12-24")).toBe(3);
    // A steady cap of 0 holds all marketing, whatever the schedule says.
    expect(marketingCapForDay({ ...base, marketingDailyCap: 0 }, "2026-12-24")).toBe(0);
  });

  it("gives the steady cap when there is no schedule", () => {
    for (const warmUp of [undefined, null]) {
      const config = { ...base, marketingWarmUp: warmUp, marketingDailyCap: 7 };
      expect(marketingCapForDay(config, "2026-12-22")).toBe(7);
      expect(marketingCapForDay({ ...config, marketingDailyCap: null }, "2026-12-22")).toBeNull();
    }
  });

  it("lets a day have 0, which holds all marketing that day", () => {
    const config = { ...base, marketingWarmUp: { startDay: "2026-12-22", dailyCaps: [0, 5] } };
    expect(marketingCapForDay(config, "2026-12-22")).toBe(0);
    expect(marketingCapForDay(config, "2026-12-23")).toBe(5);
  });

  it("counts days across a month and a year, and in a leap year", () => {
    const config = {
      ...base,
      marketingWarmUp: { startDay: "2026-12-30", dailyCaps: [1, 2, 3, 4, 5] },
    };
    expect(marketingCapForDay(config, "2026-12-31")).toBe(2);
    expect(marketingCapForDay(config, "2027-01-01")).toBe(3);
    const leap = { ...base, marketingWarmUp: { startDay: "2028-02-28", dailyCaps: [1, 2, 3] } };
    expect(marketingCapForDay(leap, "2028-02-29")).toBe(2);
    expect(marketingCapForDay(leap, "2028-03-01")).toBe(3);
  });
});

describe("the warm-up in trySendSlot", () => {
  // Sends as many marketing emails as the limiter lets through on one day.
  function sendAll(
    config: SendLimiterConfig,
    state = initialSendLimiterState(config, day("2026-12-22")),
    at = "2026-12-22",
    tries = 20,
  ) {
    let current = state;
    let allowed = 0;
    let last: ReturnType<typeof trySendSlot> | undefined;
    for (let i = 0; i < tries; i++) {
      last = trySendSlot(config, current, "marketing", day(at));
      current = last.state;
      if (last.allowed) allowed += 1;
    }
    return { allowed, state: current, last };
  }

  it("lets through as many marketing sends as the day allows, and then holds", () => {
    const first = sendAll(base);
    expect(first.allowed).toBe(2);
    expect(first.last).toMatchObject({ allowed: false, reason: "marketing_daily_cap" });
  });

  it("allows more on the next day, with a new count", () => {
    const first = sendAll(base);
    const second = sendAll(base, first.state, "2026-12-23");
    expect(second.allowed).toBe(4);
    const third = sendAll(base, second.state, "2026-12-24");
    expect(third.allowed).toBe(6);
  });

  it("holds nothing after the warm-up when there is no steady cap", () => {
    const state = initialSendLimiterState(base, day("2026-12-25"));
    expect(sendAll(base, state, "2026-12-25", 50).allowed).toBe(50);
  });

  it("keeps to the steady cap after the warm-up", () => {
    const config = { ...base, marketingDailyCap: 9 };
    const state = initialSendLimiterState(config, day("2026-12-25"));
    expect(sendAll(config, state, "2026-12-25", 50).allowed).toBe(9);
  });

  it("says to wait until the next UTC midnight when the day is spent", () => {
    const first = sendAll(base);
    expect(first.last).toMatchObject({ allowed: false, reason: "marketing_daily_cap" });
    if (first.last && !first.last.allowed) {
      expect(first.last.retryAfterMs).toBe(12 * 60 * 60 * 1000);
    }
  });

  it("never holds transactional mail, even on a day with 0 and a spent day", () => {
    const zero = { ...base, marketingWarmUp: { startDay: "2026-12-22", dailyCaps: [0] } };
    let state = initialSendLimiterState(zero, day("2026-12-22"));
    for (let i = 0; i < 50; i++) {
      const decision = trySendSlot(zero, state, "transactional", day("2026-12-22"));
      expect(decision.allowed).toBe(true);
      state = decision.state;
    }
    // Marketing is held on the same day.
    expect(trySendSlot(zero, state, "marketing", day("2026-12-22"))).toMatchObject({
      allowed: false,
      reason: "marketing_daily_cap",
    });
  });

  it("does not count transactional sends against the day", () => {
    let state = initialSendLimiterState(base, day("2026-12-22"));
    for (let i = 0; i < 10; i++) {
      state = trySendSlot(base, state, "transactional", day("2026-12-22")).state;
    }
    expect(sendAll(base, state).allowed).toBe(2);
  });

  it("does not move to a better day when the clock goes back", () => {
    const first = sendAll(base, undefined, "2026-12-23");
    // The clock goes back to the day before. The state keeps its day, so the count is not reset
    // and the number of the saved day holds.
    const back = trySendSlot(base, first.state, "marketing", day("2026-12-22"));
    expect(back.allowed).toBe(false);
  });

  it("works as before when there is no schedule", () => {
    const plain = { ratePerSecond: 1000, burst: 1000, marketingDailyCap: 3 };
    expect(sendAll(plain).allowed).toBe(3);
  });
});

describe("a schedule that cannot work", () => {
  const check = (warmUp: unknown) =>
    assertSendLimiterConfig({ ...base, marketingWarmUp: warmUp as never });

  it("refuses a day that is not a real day", () => {
    for (const startDay of [
      "",
      "2026-12-2",
      "22-12-2026",
      "2026-02-30",
      "2026-13-01",
      "today",
      "2026-12-22T00:00:00Z",
    ]) {
      expect(() => check({ startDay, dailyCaps: [1] })).toThrow(/startDay/);
    }
  });

  it("refuses an empty list and numbers that are not whole numbers of at least 0", () => {
    for (const dailyCaps of [[], [-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY], [1, -2]]) {
      expect(() => check({ startDay: "2026-12-22", dailyCaps })).toThrow(/dailyCaps/);
    }
  });

  it("accepts a good schedule, a schedule of one day, a day of 0, and no schedule", () => {
    expect(() => check({ startDay: "2028-02-29", dailyCaps: [0] })).not.toThrow();
    expect(() => check({ startDay: "2026-12-22", dailyCaps: [10, 20, 30] })).not.toThrow();
    expect(() => check(null)).not.toThrow();
    expect(() => check(undefined)).not.toThrow();
  });
});
