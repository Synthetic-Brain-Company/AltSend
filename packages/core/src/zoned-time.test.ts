import { describe, expect, it } from "vitest";
import { checkZonedTime } from "./zoned-time.js";

describe("a time with a zone", () => {
  it.each([
    ["2031-01-01T09:00:00Z", "2031-01-01T09:00:00.000Z"],
    ["2031-01-01T09:00:00.5Z", "2031-01-01T09:00:00.500Z"],
    ["2031-01-01T09:00:00+05:30", "2031-01-01T03:30:00.000Z"],
    ["2031-01-01T09:00:00-08:00", "2031-01-01T17:00:00.000Z"],
    ["2032-02-29T23:59:59Z", "2032-02-29T23:59:59.000Z"],
  ])("takes %s and gives the moment in UTC", (value, moment) => {
    expect(checkZonedTime(value)).toBe(moment);
  });

  it.each([
    ["no zone", "2031-01-01T09:00:00"],
    ["a date only", "2031-01-01"],
    ["a space instead of T", "2031-01-01 09:00:00Z"],
    ["30 February", "2031-02-30T09:00:00Z"],
    ["29 February in a year that is not a leap year", "2031-02-29T09:00:00Z"],
    ["month 13", "2031-13-01T09:00:00Z"],
    ["month 0", "2031-00-10T09:00:00Z"],
    ["day 0", "2031-01-00T09:00:00Z"],
    ["31 April", "2031-04-31T09:00:00Z"],
    ["hour 24", "2031-01-01T24:00:00Z"],
    ["minute 60", "2031-01-01T09:60:00Z"],
    ["second 60", "2031-01-01T09:00:60Z"],
    ["an offset of 24 hours", "2031-01-01T09:00:00+24:00"],
    ["an offset of 60 minutes", "2031-01-01T09:00:00+05:60"],
    ["words", "tomorrow"],
    ["an empty text", ""],
  ])("refuses %s", (_, value) => {
    expect(checkZonedTime(value)).toBeNull();
  });

  it.each([null, undefined, 5, true, {}, []])("refuses a value that is not text: %j", (value) => {
    expect(checkZonedTime(value)).toBeNull();
  });
});
