import { describe, expect, it } from "vitest";
import { readDomainCheckConfig } from "./pipeline-settings.js";

// The settings of the domain check (D-122).
const HOUR = 60 * 60 * 1000;
const base = { DOMAIN_CHECK_MAX_AGE_HOURS: "168", DOMAIN_CHECK_BATCH_SIZE: "50" };

describe("readDomainCheckConfig", () => {
  it.each([undefined, ""])("is off when DOMAIN_CHECK_MAX_AGE_HOURS is %j", (value) => {
    const settings = value === undefined ? {} : { DOMAIN_CHECK_MAX_AGE_HOURS: value };
    expect(readDomainCheckConfig(settings)).toBeNull();
    // Even a batch size alone does not turn it on.
    expect(readDomainCheckConfig({ ...settings, DOMAIN_CHECK_BATCH_SIZE: "50" })).toBeNull();
  });

  it("turns the hours into milliseconds and keeps the batch size", () => {
    expect(readDomainCheckConfig(base)).toEqual({ maxAgeMs: 168 * HOUR, batchSize: 50 });
    expect(readDomainCheckConfig({ ...base, DOMAIN_CHECK_MAX_AGE_HOURS: "1" })).toEqual({
      maxAgeMs: HOUR,
      batchSize: 50,
    });
  });

  it.each(["0", "-5", "1.5", "a week", "1e3", " 24", "24 ", "0x10", "99999999999999999999"])(
    "refuses %j hours, and names the setting",
    (hours) => {
      expect(() => readDomainCheckConfig({ ...base, DOMAIN_CHECK_MAX_AGE_HOURS: hours })).toThrow(
        /DOMAIN_CHECK_MAX_AGE_HOURS/,
      );
    },
  );

  it("refuses hours so big that the milliseconds are not safe", () => {
    expect(() =>
      readDomainCheckConfig({ ...base, DOMAIN_CHECK_MAX_AGE_HOURS: "9007199254740991" }),
    ).toThrow(/DOMAIN_CHECK_MAX_AGE_HOURS is too big/);
  });

  it.each([undefined, "", "0", "-1", "ten", "1.5"])(
    "refuses the batch size %j, and names the setting",
    (size) => {
      const settings =
        size === undefined
          ? { DOMAIN_CHECK_MAX_AGE_HOURS: "168" }
          : { ...base, DOMAIN_CHECK_BATCH_SIZE: size };
      expect(() => readDomainCheckConfig(settings)).toThrow(/DOMAIN_CHECK_BATCH_SIZE/);
    },
  );

  it("never shows a value in an error", () => {
    expect(() =>
      readDomainCheckConfig({ ...base, DOMAIN_CHECK_MAX_AGE_HOURS: "secret-value" }),
    ).toThrow(/^(?!.*secret-value)/);
  });
});
