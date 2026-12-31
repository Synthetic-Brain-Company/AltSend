import { describe, expect, it } from "vitest";
import { readMarketingWarmUp, readSendLimiterConfig } from "./send-limiter-settings.js";

// The two settings of the warm-up schedule of the marketing stream (D-132).
const good = { MARKETING_WARMUP_START: "2026-12-22", MARKETING_WARMUP_DAILY_CAPS: "50,100,200" };

describe("readMarketingWarmUp", () => {
  it("reads a start day and a list of numbers", () => {
    expect(readMarketingWarmUp(good)).toEqual({
      startDay: "2026-12-22",
      dailyCaps: [50, 100, 200],
    });
  });

  it("reads one day, and a day of 0", () => {
    expect(readMarketingWarmUp({ ...good, MARKETING_WARMUP_DAILY_CAPS: "0" })).toEqual({
      startDay: "2026-12-22",
      dailyCaps: [0],
    });
    expect(readMarketingWarmUp({ ...good, MARKETING_WARMUP_DAILY_CAPS: "0,10" })).toEqual({
      startDay: "2026-12-22",
      dailyCaps: [0, 10],
    });
  });

  it("means no schedule when neither setting is set, or both are empty", () => {
    expect(readMarketingWarmUp({})).toBeNull();
    expect(
      readMarketingWarmUp({ MARKETING_WARMUP_START: "", MARKETING_WARMUP_DAILY_CAPS: "" }),
    ).toBeNull();
  });

  it("needs both settings, and names the one that is missing", () => {
    expect(() => readMarketingWarmUp({ MARKETING_WARMUP_START: "2026-12-22" })).toThrow(
      /MARKETING_WARMUP_DAILY_CAPS is not set/,
    );
    expect(() => readMarketingWarmUp({ MARKETING_WARMUP_DAILY_CAPS: "5" })).toThrow(
      /MARKETING_WARMUP_START is not set/,
    );
    expect(() =>
      readMarketingWarmUp({ MARKETING_WARMUP_START: "", MARKETING_WARMUP_DAILY_CAPS: "5" }),
    ).toThrow(/MARKETING_WARMUP_START is not set/);
    expect(() =>
      readMarketingWarmUp({
        MARKETING_WARMUP_START: "2026-12-22",
        MARKETING_WARMUP_DAILY_CAPS: "",
      }),
    ).toThrow(/MARKETING_WARMUP_DAILY_CAPS is not set/);
  });

  it.each([
    "2026-12-2",
    "22-12-2026",
    "tomorrow",
    " 2026-12-22",
    "2026-12-22 ",
    "2026-12-22T00:00:00Z",
    "2026-02-30",
    "2026-13-01",
    "2026-00-10",
  ])("refuses the start day %j, and names the setting without the value", (value) => {
    let message = "";
    try {
      readMarketingWarmUp({ ...good, MARKETING_WARMUP_START: value });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("MARKETING_WARMUP_START");
    expect(message).not.toContain(`"${value}"`);
  });

  it.each([
    "50, 100",
    "50,,100",
    ",50",
    "50,",
    "-5",
    "5.5",
    "1e3",
    "five",
    "50;100",
    " 50",
    "0x10",
    "99999999999999999999",
  ])("refuses the numbers %j, and names the setting without the value", (value) => {
    let message = "";
    try {
      readMarketingWarmUp({ ...good, MARKETING_WARMUP_DAILY_CAPS: value });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("MARKETING_WARMUP_DAILY_CAPS");
    expect(message).not.toContain(`"${value}"`);
  });

  it("allows 366 days and refuses 367", () => {
    const list = (days: number) => Array.from({ length: days }, () => "5").join(",");
    expect(
      readMarketingWarmUp({ ...good, MARKETING_WARMUP_DAILY_CAPS: list(366) })?.dailyCaps,
    ).toHaveLength(366);
    expect(() => readMarketingWarmUp({ ...good, MARKETING_WARMUP_DAILY_CAPS: list(367) })).toThrow(
      /too many days/,
    );
  });
});

describe("the three old limiter settings", () => {
  it("do not change when a schedule is set: the base config never has it", () => {
    const config = readSendLimiterConfig({
      SES_RATE_PER_SECOND: "14",
      SES_BURST: "20",
      MARKETING_DAILY_CAP: "100",
      ...good,
    });
    expect(config).toEqual({ ratePerSecond: 14, burst: 20, marketingDailyCap: 100 });
    expect("marketingWarmUp" in config).toBe(false);
  });

  it("do not need the schedule: a bad schedule does not stop the base read", () => {
    expect(() =>
      readSendLimiterConfig({
        SES_RATE_PER_SECOND: "14",
        SES_BURST: "20",
        MARKETING_DAILY_CAP: "100",
        MARKETING_WARMUP_START: "nope",
        MARKETING_WARMUP_DAILY_CAPS: "x",
      }),
    ).not.toThrow();
  });
});
