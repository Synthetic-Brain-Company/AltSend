import { describe, expect, it } from "vitest";
import {
  type AutoPauseConfig,
  type AutoPauseInput,
  assertAutoPauseConfig,
  DEFAULT_AUTO_PAUSE_RATES,
  DEFAULT_AUTO_PAUSE_SAMPLES,
  evaluateAutoPause,
} from "./auto-pause.js";

const config: AutoPauseConfig = { ...DEFAULT_AUTO_PAUSE_RATES, minSample: 100 };

function input(overrides: Partial<AutoPauseInput> = {}): AutoPauseInput {
  return {
    send: { recipients: 1000, hardBounces: 0 },
    last30Days: { sent: 10_000, complaints: 0 },
    ...overrides,
  };
}

describe("auto-pause", () => {
  describe("the rates from CLAUDE.md", () => {
    it("are 4% of one send for bounces and 0.08% over 30 days for complaints", () => {
      expect(DEFAULT_AUTO_PAUSE_RATES).toEqual({
        maxBounceRatePerSend: 0.04,
        maxComplaintRate: 0.0008,
      });
    });
  });

  describe("bounces, per send", () => {
    it("does not pause on a clean send", () => {
      expect(evaluateAutoPause(config, input())).toEqual({
        pause: false,
        reasons: [],
        bounceRate: 0,
        complaintRate: 0,
      });
    });

    it("does not pause just under 4%", () => {
      const result = evaluateAutoPause(
        config,
        input({ send: { recipients: 1000, hardBounces: 39 } }),
      );
      expect(result.pause).toBe(false);
      expect(result.bounceRate).toBeCloseTo(0.039);
    });

    it("pauses at exactly 4%", () => {
      const result = evaluateAutoPause(
        config,
        input({ send: { recipients: 1000, hardBounces: 40 } }),
      );
      expect(result).toMatchObject({ pause: true, reasons: ["bounce_rate"] });
    });

    it("pauses above 4%", () => {
      const result = evaluateAutoPause(
        config,
        input({ send: { recipients: 200, hardBounces: 50 } }),
      );
      expect(result).toMatchObject({ pause: true, reasons: ["bounce_rate"], bounceRate: 0.25 });
    });

    it("judges each send on its own, not on a 30 day average", () => {
      const bad = evaluateAutoPause(
        config,
        input({
          send: { recipients: 100, hardBounces: 10 },
          last30Days: { sent: 1_000_000, complaints: 0 },
        }),
      );
      expect(bad.pause).toBe(true);
    });
  });

  describe("complaints, over 30 days", () => {
    it("does not pause just under 0.08%", () => {
      const result = evaluateAutoPause(
        config,
        input({ last30Days: { sent: 10_000, complaints: 7 } }),
      );
      expect(result.pause).toBe(false);
    });

    it("pauses at exactly 0.08%", () => {
      const result = evaluateAutoPause(
        config,
        input({ last30Days: { sent: 10_000, complaints: 8 } }),
      );
      expect(result).toMatchObject({ pause: true, reasons: ["complaint_rate"] });
    });

    it("pauses above 0.08%", () => {
      const result = evaluateAutoPause(
        config,
        input({ last30Days: { sent: 5000, complaints: 20 } }),
      );
      expect(result).toMatchObject({ pause: true, reasons: ["complaint_rate"] });
    });

    it("is not moved by one send's size", () => {
      const result = evaluateAutoPause(
        config,
        input({
          send: { recipients: 5, hardBounces: 0 },
          last30Days: { sent: 10_000, complaints: 8 },
        }),
      );
      expect(result.pause).toBe(true);
    });
  });

  describe("both at once", () => {
    it("lists both reasons", () => {
      const result = evaluateAutoPause(
        config,
        input({
          send: { recipients: 1000, hardBounces: 100 },
          last30Days: { sent: 10_000, complaints: 50 },
        }),
      );
      expect(result).toMatchObject({
        pause: true,
        reasons: ["bounce_rate", "complaint_rate"],
      });
    });
  });

  describe("small samples", () => {
    it("does not pause on one bounce out of one email", () => {
      const result = evaluateAutoPause(config, input({ send: { recipients: 1, hardBounces: 1 } }));
      expect(result.pause).toBe(false);
      // The rate is still reported.
      expect(result.bounceRate).toBe(1);
    });

    it("does not pause on one complaint out of a few emails", () => {
      const result = evaluateAutoPause(config, input({ last30Days: { sent: 50, complaints: 1 } }));
      expect(result.pause).toBe(false);
      expect(result.complaintRate).toBe(0.02);
    });

    it("pauses once the sample reaches the minimum", () => {
      const result = evaluateAutoPause(
        config,
        input({ send: { recipients: 100, hardBounces: 50 } }),
      );
      expect(result.pause).toBe(true);
    });

    it("takes the minimum from the settings", () => {
      const strict = { ...config, minSample: 1 };
      const result = evaluateAutoPause(strict, input({ send: { recipients: 1, hardBounces: 1 } }));
      expect(result.pause).toBe(true);
    });
  });

  describe("a separate minimum for bounces (D-018)", () => {
    const split: AutoPauseConfig = { ...config, minSample: 1000, minBounceSample: 200 };

    it("has the numbers Mridu chose", () => {
      expect(DEFAULT_AUTO_PAUSE_SAMPLES).toEqual({
        minSample: 1000,
        minBounceSample: 200,
        bounceWindow: 500,
      });
      // The bounce check can only fire if its minimum fits in its window.
      expect(DEFAULT_AUTO_PAUSE_SAMPLES.minBounceSample).toBeLessThanOrEqual(
        DEFAULT_AUTO_PAUSE_SAMPLES.bounceWindow,
      );
    });

    it("lets the bounce rate pause at its own minimum, below the complaint minimum", () => {
      // 8 of 200 is exactly 4%.
      const result = evaluateAutoPause(split, input({ send: { recipients: 200, hardBounces: 8 } }));
      expect(result).toMatchObject({ pause: true, reasons: ["bounce_rate"] });
    });

    it("does not pause on a bounce sample under its own minimum", () => {
      const result = evaluateAutoPause(
        split,
        input({ send: { recipients: 199, hardBounces: 199 } }),
      );
      expect(result.pause).toBe(false);
    });

    it("keeps the complaint minimum at minSample", () => {
      const result = evaluateAutoPause(
        { ...split, minBounceSample: 1 },
        input({ last30Days: { sent: 999, complaints: 999 } }),
      );
      expect(result.pause).toBe(false);
    });

    it("uses minSample for bounces when minBounceSample is left out", () => {
      const result = evaluateAutoPause(
        { ...config, minSample: 1000 },
        input({ send: { recipients: 500, hardBounces: 500 } }),
      );
      expect(result.pause).toBe(false);
    });

    it("refuses a bounce minimum that cannot work", () => {
      for (const minBounceSample of [0, -1, 1.5, Number.NaN]) {
        expect(() => assertAutoPauseConfig({ ...config, minBounceSample })).toThrow();
      }
    });
  });

  describe("no mail", () => {
    it("reports no rate and does not pause", () => {
      const result = evaluateAutoPause(
        { ...config, minSample: 1 },
        input({ send: { recipients: 0, hardBounces: 0 }, last30Days: { sent: 0, complaints: 0 } }),
      );
      expect(result).toEqual({ pause: false, reasons: [], bounceRate: null, complaintRate: null });
    });
  });

  describe("settings and counts", () => {
    it("takes the limits from the settings", () => {
      const loose = { maxBounceRatePerSend: 0.5, maxComplaintRate: 0.5, minSample: 10 };
      const result = evaluateAutoPause(
        loose,
        input({ send: { recipients: 1000, hardBounces: 400 } }),
      );
      expect(result.pause).toBe(false);
    });

    it("refuses settings that cannot work", () => {
      const bad: AutoPauseConfig[] = [
        { ...config, maxBounceRatePerSend: 0 },
        { ...config, maxBounceRatePerSend: 1.5 },
        { ...config, maxBounceRatePerSend: Number.NaN },
        { ...config, maxComplaintRate: -0.1 },
        { ...config, maxComplaintRate: 0 },
        { ...config, minSample: 0 },
        { ...config, minSample: 1.5 },
      ];
      for (const cfg of bad) {
        expect(() => assertAutoPauseConfig(cfg)).toThrow();
        expect(() => evaluateAutoPause(cfg, input())).toThrow();
      }
    });

    it("accepts good settings", () => {
      expect(() => assertAutoPauseConfig(config)).not.toThrow();
      expect(() =>
        assertAutoPauseConfig({ maxBounceRatePerSend: 1, maxComplaintRate: 1, minSample: 1 }),
      ).not.toThrow();
    });

    it("refuses counts that are negative or not whole numbers", () => {
      const bad: AutoPauseInput[] = [
        { send: { recipients: -1, hardBounces: 0 }, last30Days: { sent: 0, complaints: 0 } },
        { send: { recipients: 10, hardBounces: 0.5 }, last30Days: { sent: 0, complaints: 0 } },
        { send: { recipients: 10, hardBounces: 0 }, last30Days: { sent: -5, complaints: 0 } },
        {
          send: { recipients: 10, hardBounces: 0 },
          last30Days: { sent: 5, complaints: Number.NaN },
        },
      ];
      for (const value of bad) expect(() => evaluateAutoPause(config, value)).toThrow();
    });
  });
});
