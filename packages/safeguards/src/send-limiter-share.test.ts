import { describe, expect, it } from "vitest";
import {
  assertSendLimiterConfig,
  initialSendLimiterState,
  type MarketingAccountState,
  type SendLimiterConfig,
  tryMarketingAccountSlot,
  trySendSlot,
} from "./send-limiter.js";

// How marketing shares the send rate and the day (D-147): reserved slots, so transactional goes
// first, and a daily cap for each account. 10 sends a second, a burst of 5, no other cap.
const base: SendLimiterConfig = { ratePerSecond: 10, burst: 5, marketingDailyCap: null };
const T0 = Date.UTC(2027, 0, 5, 10, 0, 0);
const MIDNIGHT = Date.UTC(2027, 0, 6, 0, 0, 0);

describe("reserved slots: transactional goes first", () => {
  const config: SendLimiterConfig = { ...base, marketingReservedSlots: 2 };

  it("lets marketing use the burst down to the reserve, and then holds it", () => {
    let state = initialSendLimiterState(config, T0);
    // 5 slots, 2 reserved: marketing may take 3.
    for (let i = 0; i < 3; i++) {
      const step = trySendSlot(config, state, "marketing", T0);
      expect(step.allowed).toBe(true);
      state = step.state;
    }
    const held = trySendSlot(config, state, "marketing", T0);
    expect(held.allowed).toBe(false);
    if (!held.allowed) {
      expect(held.reason).toBe("rate");
      // It needs 3 slots free and has 2: one slot more, at 10 a second, is 100 ms.
      expect(held.retryAfterMs).toBe(100);
    }
  });

  it("leaves the reserved slots to transactional, which takes them at once", () => {
    let state = initialSendLimiterState(config, T0);
    for (let i = 0; i < 3; i++) {
      const step = trySendSlot(config, state, "marketing", T0);
      state = step.state;
    }
    for (let i = 0; i < 2; i++) {
      const step = trySendSlot(config, state, "transactional", T0);
      expect(step.allowed).toBe(true);
      state = step.state;
    }
    expect(trySendSlot(config, state, "transactional", T0).allowed).toBe(false);
  });

  it("gives marketing starving slots back only when slots are free above the reserve", () => {
    let state = initialSendLimiterState(config, T0);
    for (let i = 0; i < 5; i++) state = trySendSlot(config, state, "transactional", T0).state;
    // 0 slots left. After 0.2 s there are 2, which is the reserve: marketing still waits.
    expect(trySendSlot(config, state, "marketing", T0 + 200).allowed).toBe(false);
    // After 0.3 s there are 3, which is 1 and the reserve.
    expect(trySendSlot(config, state, "marketing", T0 + 300).allowed).toBe(true);
    // Transactional needed only 1, after 0.1 s.
    expect(trySendSlot(config, state, "transactional", T0 + 100).allowed).toBe(true);
  });

  it("uses a slot for one send, not for the reserve too", () => {
    const state = initialSendLimiterState(config, T0);
    const step = trySendSlot(config, state, "marketing", T0);
    expect(step.allowed).toBe(true);
    expect(step.state.tokens).toBe(4);
  });

  it("never changes what transactional needs, whatever the reserve is", () => {
    const wide: SendLimiterConfig = { ...base, marketingReservedSlots: 4 };
    let state = initialSendLimiterState(wide, T0);
    for (let i = 0; i < 5; i++) {
      const step = trySendSlot(wide, state, "transactional", T0);
      expect(step.allowed).toBe(true);
      state = step.state;
    }
  });

  it("does nothing when there is no reserve, or the reserve is 0", () => {
    for (const reserved of [undefined, 0]) {
      const plain: SendLimiterConfig = { ...base, marketingReservedSlots: reserved };
      let state = initialSendLimiterState(plain, T0);
      for (let i = 0; i < 5; i++) {
        const step = trySendSlot(plain, state, "marketing", T0);
        expect(step.allowed).toBe(true);
        state = step.state;
      }
      expect(trySendSlot(plain, state, "marketing", T0).allowed).toBe(false);
    }
  });

  it("refuses a reserve that leaves no room for one marketing send", () => {
    expect(() => assertSendLimiterConfig({ ...base, marketingReservedSlots: 5 })).toThrow(
      /room for one marketing send/,
    );
    expect(() => assertSendLimiterConfig({ ...base, marketingReservedSlots: 4 })).not.toThrow();
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses the reserve %s", (value) => {
    expect(() => assertSendLimiterConfig({ ...base, marketingReservedSlots: value })).toThrow(
      /marketingReservedSlots/,
    );
  });
});

describe("a daily cap for each account", () => {
  const config: SendLimiterConfig = { ...base, marketingAccountDailyCap: 2 };

  it("counts up to the cap, then holds until the next UTC midnight", () => {
    let saved: MarketingAccountState | undefined;
    for (const expected of [1, 2]) {
      const step = tryMarketingAccountSlot(config, saved, T0);
      expect(step.allowed).toBe(true);
      expect(step.state).toEqual({ day: "2027-01-05", sentToday: expected });
      saved = step.state;
    }
    const held = tryMarketingAccountSlot(config, saved, T0);
    expect(held).toMatchObject({
      allowed: false,
      reason: "marketing_account_cap",
      retryAfterMs: MIDNIGHT - T0,
    });
    // A held answer does not add to the count.
    expect(held.state.sentToday).toBe(2);
  });

  it("starts again on a new day", () => {
    const step = tryMarketingAccountSlot(
      config,
      { day: "2027-01-05", sentToday: 2 },
      MIDNIGHT + 1000,
    );
    expect(step).toEqual({ allowed: true, state: { day: "2027-01-06", sentToday: 1 } });
  });

  it("counts a clock that goes back as the same day", () => {
    const step = tryMarketingAccountSlot(config, { day: "2027-01-06", sentToday: 2 }, T0);
    expect(step.allowed).toBe(false);
  });

  it("holds an account with a cap of 0 at once", () => {
    const step = tryMarketingAccountSlot({ ...base, marketingAccountDailyCap: 0 }, undefined, T0);
    expect(step.allowed).toBe(false);
  });

  it("keeps the count of one account apart from the count of another", () => {
    const full: MarketingAccountState = { day: "2027-01-05", sentToday: 2 };
    expect(tryMarketingAccountSlot(config, full, T0).allowed).toBe(false);
    expect(tryMarketingAccountSlot(config, undefined, T0).allowed).toBe(true);
  });

  it.each([undefined, null])("allows every send and counts nothing when the cap is %s", (cap) => {
    const open: SendLimiterConfig = { ...base, marketingAccountDailyCap: cap };
    const saved: MarketingAccountState = { day: "2027-01-05", sentToday: 999 };
    expect(tryMarketingAccountSlot(open, saved, T0)).toEqual({ allowed: true, state: saved });
  });

  it.each([-1, 1.5, Number.NaN])("refuses the cap %s", (value) => {
    expect(() => assertSendLimiterConfig({ ...base, marketingAccountDailyCap: value })).toThrow(
      /marketingAccountDailyCap/,
    );
  });

  it("is never asked by the rate rule: a capped account is the caller's job", () => {
    // trySendSlot knows nothing about accounts. A transactional send cannot be held by the cap.
    const state = initialSendLimiterState(config, T0);
    expect(trySendSlot(config, state, "transactional", T0).allowed).toBe(true);
    expect(
      trySendSlot({ ...config, marketingAccountDailyCap: 0 }, state, "transactional", T0),
    ).toMatchObject({ allowed: true });
  });
});
