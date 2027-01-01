import { describe, expect, it } from "vitest";
import { readMarketingShare } from "./send-limiter-settings.js";

// The two settings of how marketing shares the send rate and the day (D-147).

describe("readMarketingShare", () => {
  it("means no reserve and no cap for an account when nothing is set", () => {
    expect(readMarketingShare({})).toEqual({
      marketingReservedSlots: 0,
      marketingAccountDailyCap: null,
    });
    expect(
      readMarketingShare({ MARKETING_RESERVED_SLOTS: "", MARKETING_ACCOUNT_DAILY_CAP: "" }),
    ).toEqual({ marketingReservedSlots: 0, marketingAccountDailyCap: null });
  });

  it("reads both numbers", () => {
    expect(
      readMarketingShare({ MARKETING_RESERVED_SLOTS: "2", MARKETING_ACCOUNT_DAILY_CAP: "500" }),
    ).toEqual({ marketingReservedSlots: 2, marketingAccountDailyCap: 500 });
  });

  it("reads the word none as no cap, and 0 as a cap of 0", () => {
    expect(
      readMarketingShare({ MARKETING_ACCOUNT_DAILY_CAP: "none" }).marketingAccountDailyCap,
    ).toBe(null);
    expect(readMarketingShare({ MARKETING_ACCOUNT_DAILY_CAP: "0" }).marketingAccountDailyCap).toBe(
      0,
    );
    expect(readMarketingShare({ MARKETING_RESERVED_SLOTS: "0" }).marketingReservedSlots).toBe(0);
  });

  it.each(["-1", "1.5", "1e3", " 2", "two", "0x2", "+2"])(
    "refuses the reserve %j, and names the setting and not the value",
    (value) => {
      expect(() => readMarketingShare({ MARKETING_RESERVED_SLOTS: value })).toThrow(
        "The setting MARKETING_RESERVED_SLOTS must be a whole number, such as 2. Fix it.",
      );
    },
  );

  it.each(["-1", "1.5", "1e3", "None", "lots", "500 "])(
    "refuses the account cap %j, and names the setting and not the value",
    (value) => {
      expect(() => readMarketingShare({ MARKETING_ACCOUNT_DAILY_CAP: value })).toThrow(
        "The setting MARKETING_ACCOUNT_DAILY_CAP must be a whole number, or the word none. Fix it.",
      );
    },
  );

  it("refuses a number that is too big", () => {
    expect(() => readMarketingShare({ MARKETING_RESERVED_SLOTS: "99999999999999999999" })).toThrow(
      /too big/,
    );
    expect(() =>
      readMarketingShare({ MARKETING_ACCOUNT_DAILY_CAP: "99999999999999999999" }),
    ).toThrow(/too big/);
  });
});
