import { describe, expect, it } from "vitest";
import { readSendLimiterConfig, type SendLimiterSettings } from "./send-limiter-settings.js";

const good: SendLimiterSettings = {
  SES_RATE_PER_SECOND: "14",
  SES_BURST: "20",
  MARKETING_DAILY_CAP: "100",
};

describe("readSendLimiterConfig", () => {
  it("turns the three settings into a config", () => {
    expect(readSendLimiterConfig(good)).toEqual({
      ratePerSecond: 14,
      burst: 20,
      marketingDailyCap: 100,
    });
  });

  it("accepts a rate and a burst with a decimal part", () => {
    expect(
      readSendLimiterConfig({ ...good, SES_RATE_PER_SECOND: "0.5", SES_BURST: "1.5" }),
    ).toMatchObject({ ratePerSecond: 0.5, burst: 1.5 });
  });

  it("reads the word none as no marketing cap", () => {
    expect(readSendLimiterConfig({ ...good, MARKETING_DAILY_CAP: "none" })).toMatchObject({
      marketingDailyCap: null,
    });
  });

  it("reads 0 as a real cap that holds all marketing", () => {
    expect(readSendLimiterConfig({ ...good, MARKETING_DAILY_CAP: "0" })).toMatchObject({
      marketingDailyCap: 0,
    });
  });

  describe("a missing setting", () => {
    it.each(["SES_RATE_PER_SECOND", "SES_BURST", "MARKETING_DAILY_CAP"] as const)(
      "stops the limiter when %s is not set, and names it",
      (name) => {
        const settings: SendLimiterSettings = { ...good };
        delete settings[name];
        expect(() => readSendLimiterConfig(settings)).toThrow(
          `The setting ${name} is not set. Set it in the Cloudflare settings and retry.`,
        );
      },
    );

    it.each(["SES_RATE_PER_SECOND", "SES_BURST", "MARKETING_DAILY_CAP"] as const)(
      "stops the limiter when %s is empty",
      (name) => {
        expect(() => readSendLimiterConfig({ ...good, [name]: "" })).toThrow(
          `The setting ${name} is not set.`,
        );
      },
    );

    it("stops the limiter when nothing is set", () => {
      expect(() => readSendLimiterConfig({})).toThrow(/is not set/);
    });
  });

  describe("a bad setting", () => {
    // Text that looks like a number to a person, or to `Number()`, but is not a plain number.
    const notPlain = [
      "abc",
      "-1",
      "+1",
      "1e3",
      "0x10",
      " 5",
      "5 ",
      "1.",
      ".5",
      "1,5",
      "NaN",
      "Infinity",
    ];

    it.each(notPlain)("refuses the rate %j", (value) => {
      expect(() => readSendLimiterConfig({ ...good, SES_RATE_PER_SECOND: value })).toThrow(
        /SES_RATE_PER_SECOND must be a plain number above 0/,
      );
    });

    it.each(notPlain)("refuses the burst %j", (value) => {
      expect(() => readSendLimiterConfig({ ...good, SES_BURST: value })).toThrow(
        /SES_BURST must be a plain number above 0/,
      );
    });

    it.each(["abc", "-1", "1.5", "1e2", " 10", "10 ", "None", "NONE", "null", "unlimited"])(
      "refuses the cap %j",
      (value) => {
        expect(() => readSendLimiterConfig({ ...good, MARKETING_DAILY_CAP: value })).toThrow(
          /MARKETING_DAILY_CAP must be a whole number, or the word none/,
        );
      },
    );

    it("refuses a rate of 0, because a limiter that never refills would stop all mail", () => {
      expect(() => readSendLimiterConfig({ ...good, SES_RATE_PER_SECOND: "0" })).toThrow(
        /ratePerSecond must be a number above 0/,
      );
    });

    it("refuses a burst below 1, because no send could ever pass", () => {
      expect(() => readSendLimiterConfig({ ...good, SES_BURST: "0.5" })).toThrow(
        /burst must be a number of at least 1/,
      );
      expect(() => readSendLimiterConfig({ ...good, SES_BURST: "0" })).toThrow(
        /burst must be a number of at least 1/,
      );
    });
  });
});
