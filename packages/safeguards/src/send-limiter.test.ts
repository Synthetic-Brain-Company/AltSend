import { describe, expect, it } from "vitest";
import {
  assertSendLimiterConfig,
  initialSendLimiterState,
  type SendLimiterConfig,
  type SendLimiterState,
  type Stream,
  trySendSlot,
} from "./send-limiter.js";

// 14 sends a second with a burst of 5. A marketing cap of 3 a day keeps the tests short.
const config: SendLimiterConfig = { ratePerSecond: 14, burst: 5, marketingDailyCap: 3 };
const T0 = Date.UTC(2026, 11, 22, 10, 0, 0);

// Asks for a slot and keeps the state, like the Durable Object does.
function ask(state: SendLimiterState, stream: Stream, now: number, cfg = config) {
  const decision = trySendSlot(cfg, state, stream, now);
  return { decision, state: decision.state };
}

describe("send limiter", () => {
  describe("account send rate", () => {
    it("allows a full burst at once, then waits", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 5; i++) {
        const step = ask(state, "transactional", T0);
        expect(step.decision.allowed).toBe(true);
        state = step.state;
      }
      const sixth = ask(state, "transactional", T0);
      expect(sixth.decision).toMatchObject({ allowed: false, reason: "rate" });
    });

    it("says how long to wait, and the send works after that wait", () => {
      let state = initialSendLimiterState({ ...config, burst: 1 }, T0);
      state = ask(state, "transactional", T0, { ...config, burst: 1 }).state;
      const denied = ask(state, "transactional", T0, { ...config, burst: 1 });
      if (denied.decision.allowed) throw new Error("Expected a wait.");
      expect(denied.decision.retryAfterMs).toBe(Math.ceil(1000 / 14));
      const later = ask(denied.state, "transactional", T0 + denied.decision.retryAfterMs, {
        ...config,
        burst: 1,
      });
      expect(later.decision.allowed).toBe(true);
    });

    it("refills over time but never past the burst", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 5; i++) state = ask(state, "transactional", T0).state;
      // One second later 14 slots would have come back, but the burst caps it at 5.
      const later = T0 + 1000;
      let allowed = 0;
      for (let i = 0; i < 10; i++) {
        const step = ask(state, "transactional", later);
        if (step.decision.allowed) allowed++;
        state = step.state;
      }
      expect(allowed).toBe(5);
    });

    it("keeps a fraction of a slot between calls", () => {
      let state = initialSendLimiterState({ ...config, burst: 1 }, T0);
      const cfg = { ...config, burst: 1 };
      state = ask(state, "transactional", T0, cfg).state;
      // Ten calls 10 ms apart each add 0.14 of a slot. Together they pass 1.
      let allowed = 0;
      for (let i = 1; i <= 10; i++) {
        const step = ask(state, "transactional", T0 + i * 10, cfg);
        if (step.decision.allowed) allowed++;
        state = step.state;
      }
      expect(allowed).toBe(1);
    });

    it("treats a clock that goes back as no time passing", () => {
      let state = initialSendLimiterState({ ...config, burst: 1 }, T0);
      const cfg = { ...config, burst: 1 };
      state = ask(state, "transactional", T0, cfg).state;
      const step = ask(state, "transactional", T0 - 60_000, cfg);
      expect(step.decision.allowed).toBe(false);
      expect(step.state.tokens).toBeGreaterThanOrEqual(0);
      expect(step.state.refilledAt).toBe(T0);
    });

    it("limits marketing and transactional together", () => {
      let state = initialSendLimiterState(config, T0);
      const cfg = { ...config, marketingDailyCap: null };
      for (let i = 0; i < 3; i++) state = ask(state, "marketing", T0, cfg).state;
      for (let i = 0; i < 2; i++) state = ask(state, "transactional", T0, cfg).state;
      expect(ask(state, "transactional", T0, cfg).decision).toMatchObject({
        allowed: false,
        reason: "rate",
      });
    });

    it("does not use a slot when it denies", () => {
      let state = initialSendLimiterState({ ...config, burst: 1 }, T0);
      const cfg = { ...config, burst: 1 };
      state = ask(state, "transactional", T0, cfg).state;
      const first = ask(state, "transactional", T0, cfg);
      const second = ask(first.state, "transactional", T0, cfg);
      expect(second.state.tokens).toBe(first.state.tokens);
    });
  });

  describe("marketing daily cap", () => {
    it("stops marketing after the cap and says to wait until the next UTC day", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 3; i++) {
        const step = ask(state, "marketing", T0);
        expect(step.decision.allowed).toBe(true);
        state = step.state;
      }
      const fourth = ask(state, "marketing", T0);
      if (fourth.decision.allowed) throw new Error("Expected the cap to stop it.");
      expect(fourth.decision.reason).toBe("marketing_daily_cap");
      // 10:00 UTC to the next midnight is 14 hours.
      expect(fourth.decision.retryAfterMs).toBe(14 * 3_600_000);
    });

    it("never holds transactional mail, even when the marketing cap is spent", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 3; i++) state = ask(state, "marketing", T0).state;
      expect(ask(state, "marketing", T0).decision.allowed).toBe(false);
      const sent = ask(state, "transactional", T0);
      expect(sent.decision.allowed).toBe(true);
    });

    it("never holds transactional mail when the cap is 0", () => {
      const cfg = { ...config, marketingDailyCap: 0 };
      const state = initialSendLimiterState(cfg, T0);
      expect(ask(state, "marketing", T0, cfg).decision).toMatchObject({
        allowed: false,
        reason: "marketing_daily_cap",
      });
      expect(ask(state, "transactional", T0, cfg).decision.allowed).toBe(true);
    });

    it("does not count transactional sends against the cap", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 5; i++) state = ask(state, "transactional", T0).state;
      expect(state.marketingSentToday).toBe(0);
      // After a refill, marketing still has its full cap.
      const later = T0 + 10_000;
      for (let i = 0; i < 3; i++) {
        const step = ask(state, "marketing", later);
        expect(step.decision.allowed).toBe(true);
        state = step.state;
      }
    });

    it("lets a capped marketing send take no rate slot", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 3; i++) state = ask(state, "marketing", T0).state;
      const before = state.tokens;
      const denied = ask(state, "marketing", T0);
      expect(denied.state.tokens).toBe(before);
    });

    it("starts a new count on the next UTC day", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 3; i++) state = ask(state, "marketing", T0).state;
      const nextDay = Date.UTC(2026, 11, 23, 0, 0, 1);
      const step = ask(state, "marketing", nextDay);
      expect(step.decision.allowed).toBe(true);
      expect(step.state.day).toBe("2026-12-23");
      expect(step.state.marketingSentToday).toBe(1);
    });

    it("does not reset the count when the clock goes back across midnight", () => {
      let state = initialSendLimiterState(config, T0);
      for (let i = 0; i < 3; i++) state = ask(state, "marketing", T0).state;
      const nextDay = Date.UTC(2026, 11, 23, 0, 0, 1);
      state = ask(state, "marketing", nextDay).state;
      const back = ask(state, "marketing", T0);
      expect(back.state.day).toBe("2026-12-23");
      // The count was 1. This send is allowed, so it is 2. It did not go back to 0.
      expect(back.decision.allowed).toBe(true);
      expect(back.state.marketingSentToday).toBe(2);
    });

    it("has no daily cap when the setting is null", () => {
      const cfg = { ...config, burst: 1000, marketingDailyCap: null };
      let state = initialSendLimiterState(cfg, T0);
      for (let i = 0; i < 500; i++) {
        const step = ask(state, "marketing", T0, cfg);
        expect(step.decision.allowed).toBe(true);
        state = step.state;
      }
    });
  });

  describe("settings", () => {
    it("takes every number from the settings", () => {
      const cfg = { ratePerSecond: 1, burst: 2, marketingDailyCap: 1 };
      let state = initialSendLimiterState(cfg, T0);
      expect(state.tokens).toBe(2);
      state = ask(state, "marketing", T0, cfg).state;
      expect(ask(state, "marketing", T0, cfg).decision).toMatchObject({
        reason: "marketing_daily_cap",
      });
    });

    it("refuses settings that cannot work", () => {
      const bad: SendLimiterConfig[] = [
        { ...config, ratePerSecond: 0 },
        { ...config, ratePerSecond: -1 },
        { ...config, ratePerSecond: Number.NaN },
        { ...config, burst: 0 },
        { ...config, burst: Number.POSITIVE_INFINITY },
        { ...config, marketingDailyCap: -1 },
        { ...config, marketingDailyCap: 1.5 },
      ];
      for (const cfg of bad) {
        expect(() => assertSendLimiterConfig(cfg)).toThrow();
        expect(() => initialSendLimiterState(cfg, T0)).toThrow();
        expect(() =>
          trySendSlot(cfg, initialSendLimiterState(config, T0), "transactional", T0),
        ).toThrow();
      }
    });

    it("accepts good settings", () => {
      expect(() => assertSendLimiterConfig(config)).not.toThrow();
      expect(() =>
        assertSendLimiterConfig({ ratePerSecond: 0.5, burst: 1, marketingDailyCap: 0 }),
      ).not.toThrow();
    });
  });
});
