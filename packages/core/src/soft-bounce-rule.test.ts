import { describe, expect, it } from "vitest";
import {
  MAX_SOFT_BOUNCE_LIMIT,
  MAX_SOFT_BOUNCE_WINDOW_DAYS,
  MIN_SOFT_BOUNCE_LIMIT,
  readSoftBounceRule,
} from "./soft-bounce-rule.js";

const DAY = 24 * 60 * 60 * 1000;

describe("readSoftBounceRule", () => {
  it.each([
    [undefined, undefined],
    ["", ""],
    [undefined, ""],
    ["", undefined],
  ])("is off when neither setting is set (%j, %j)", (limit, days) => {
    expect(readSoftBounceRule(limit, days)).toBeNull();
  });

  it("reads a limit and a number of days", () => {
    expect(readSoftBounceRule("3", "7")).toEqual({ limit: 3, windowMs: 7 * DAY });
  });

  it("takes the least and the most of each", () => {
    expect(readSoftBounceRule(String(MIN_SOFT_BOUNCE_LIMIT), "1")).toEqual({
      limit: MIN_SOFT_BOUNCE_LIMIT,
      windowMs: DAY,
    });
    expect(
      readSoftBounceRule(String(MAX_SOFT_BOUNCE_LIMIT), String(MAX_SOFT_BOUNCE_WINDOW_DAYS)),
    ).toEqual({ limit: MAX_SOFT_BOUNCE_LIMIT, windowMs: MAX_SOFT_BOUNCE_WINDOW_DAYS * DAY });
  });

  it("throws when only one of the two is set, and names the one that is missing", () => {
    expect(() => readSoftBounceRule("3", undefined)).toThrow(/SOFT_BOUNCE_WINDOW_DAYS is not set/);
    expect(() => readSoftBounceRule(undefined, "7")).toThrow(/SOFT_BOUNCE_LIMIT is not set/);
    expect(() => readSoftBounceRule("3", "")).toThrow(/SOFT_BOUNCE_WINDOW_DAYS is not set/);
    expect(() => readSoftBounceRule("", "7")).toThrow(/SOFT_BOUNCE_LIMIT is not set/);
  });

  it.each(["1", "0", "101", "-3", "3.5", "three", " 3", "3 ", "1e1", "0x10", "9999999999"])(
    "refuses the limit %j and names the setting, not the value",
    (limit) => {
      expect(() => readSoftBounceRule(limit, "7")).toThrow(/SOFT_BOUNCE_LIMIT must be/);
      try {
        readSoftBounceRule(limit, "7");
      } catch (error) {
        expect(String(error)).not.toContain(`"${limit}"`);
      }
    },
  );

  it.each(["0", "366", "-1", "1.5", "week", " 7", "7 ", "1e1", "9999999999"])(
    "refuses the days %j and names the setting",
    (days) => {
      expect(() => readSoftBounceRule("3", days)).toThrow(/SOFT_BOUNCE_WINDOW_DAYS must be/);
    },
  );
});
