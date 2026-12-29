import { describe, expect, it } from "vitest";
import { readApprovalExpiryConfig } from "./pipeline-settings.js";

// The setting of the approval expiry (D-114).
const HOUR = 60 * 60 * 1000;

describe("readApprovalExpiryConfig", () => {
  it.each([undefined, ""])("is off when APPROVAL_TTL_HOURS is %j", (value) => {
    expect(
      readApprovalExpiryConfig(value === undefined ? {} : { APPROVAL_TTL_HOURS: value }),
    ).toBeNull();
  });

  it("turns the hours into milliseconds", () => {
    expect(readApprovalExpiryConfig({ APPROVAL_TTL_HOURS: "168" })).toEqual({ ttlMs: 168 * HOUR });
    expect(readApprovalExpiryConfig({ APPROVAL_TTL_HOURS: "1" })).toEqual({ ttlMs: HOUR });
  });

  it.each([
    "0",
    "-5",
    "1.5",
    "ten",
    "24 hours",
    "1e3",
    " 24",
    "24 ",
    "0x10",
    "99999999999999999999",
  ])("refuses %j, and names the setting", (hours) => {
    expect(() => readApprovalExpiryConfig({ APPROVAL_TTL_HOURS: hours })).toThrow(
      /APPROVAL_TTL_HOURS/,
    );
  });

  it("refuses a number of hours so big that the milliseconds are not safe", () => {
    expect(() => readApprovalExpiryConfig({ APPROVAL_TTL_HOURS: "9007199254740991" })).toThrow(
      /APPROVAL_TTL_HOURS is too big/,
    );
  });

  it("never shows the value in the error", () => {
    expect(() => readApprovalExpiryConfig({ APPROVAL_TTL_HOURS: "secret-value" })).toThrow(
      /^(?!.*secret-value)/,
    );
  });
});
