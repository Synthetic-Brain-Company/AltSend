import { describe, expect, it } from "vitest";
import { ceilingMonthStart, readMarketingCeiling } from "./marketing-ceiling.js";

describe("readMarketingCeiling", () => {
  it("means no ceiling when the setting is not set or empty", () => {
    expect(readMarketingCeiling(undefined)).toBeNull();
    expect(readMarketingCeiling("")).toBeNull();
  });

  it("reads a whole number above 0", () => {
    expect(readMarketingCeiling("30")).toBe(30);
    expect(readMarketingCeiling("1")).toBe(1);
    expect(readMarketingCeiling("007")).toBe(7);
  });

  it.each(["0", "-5", "3.5", "1e3", " 30", "30 ", "thirty", "0x10", "+4", "99999999999999999999"])(
    "refuses %j, and names the setting without the value",
    (value) => {
      let message = "";
      try {
        readMarketingCeiling(value);
      } catch (error) {
        message = error instanceof Error ? error.message : "";
      }
      expect(message).toContain("MARKETING_CEILING_PER_MONTH");
      expect(message).toContain("whole number");
      expect(message).not.toContain(value.trim() === "" ? "never" : `"${value}"`);
    },
  );
});

describe("ceilingMonthStart", () => {
  it("is the first moment of the month, in UTC", () => {
    expect(ceilingMonthStart(new Date("2026-12-31T23:59:59.999Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(ceilingMonthStart(new Date("2026-12-01T00:00:00.000Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(ceilingMonthStart(new Date("2027-01-01T00:00:00.000Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  it("does not move with the zone of the machine", () => {
    // 23:30 on 31 January in UTC is already February in places that are ahead of UTC.
    expect(ceilingMonthStart(new Date("2027-01-31T23:30:00.000Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  it("handles a leap year and a short month", () => {
    expect(ceilingMonthStart(new Date("2028-02-29T12:00:00.000Z")).toISOString()).toBe(
      "2028-02-01T00:00:00.000Z",
    );
  });
});
