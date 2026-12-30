import { describe, expect, it } from "vitest";
import { readScheduledSendConfig } from "./pipeline-settings.js";

// The settings of the scheduled send job (D-127).
const HOUR = 60 * 60 * 1000;
const base = { SCHEDULED_SEND_MAX_LATE_HOURS: "24", SCHEDULED_SEND_BATCH_SIZE: "20" };

describe("readScheduledSendConfig", () => {
  it.each([undefined, ""])("is off when SCHEDULED_SEND_MAX_LATE_HOURS is %j", (value) => {
    const settings = value === undefined ? {} : { SCHEDULED_SEND_MAX_LATE_HOURS: value };
    expect(readScheduledSendConfig(settings)).toBeNull();
    // Even a batch size alone does not turn it on.
    expect(readScheduledSendConfig({ ...settings, SCHEDULED_SEND_BATCH_SIZE: "20" })).toBeNull();
  });

  it("turns the hours into milliseconds and keeps the batch size", () => {
    expect(readScheduledSendConfig(base)).toEqual({ maxLateMs: 24 * HOUR, batchSize: 20 });
    expect(readScheduledSendConfig({ ...base, SCHEDULED_SEND_MAX_LATE_HOURS: "1" })).toEqual({
      maxLateMs: HOUR,
      batchSize: 20,
    });
  });

  it.each(["0", "-5", "1.5", "a day", "1e3", " 24", "24 ", "0x10", "99999999999999999999"])(
    "refuses %j hours, and names the setting",
    (hours) => {
      expect(() =>
        readScheduledSendConfig({ ...base, SCHEDULED_SEND_MAX_LATE_HOURS: hours }),
      ).toThrow(/SCHEDULED_SEND_MAX_LATE_HOURS/);
    },
  );

  it("refuses hours so big that the milliseconds are not safe", () => {
    expect(() =>
      readScheduledSendConfig({ ...base, SCHEDULED_SEND_MAX_LATE_HOURS: "9007199254740991" }),
    ).toThrow(/SCHEDULED_SEND_MAX_LATE_HOURS is too big/);
  });

  it.each([undefined, "", "0", "-1", "ten", "1.5"])(
    "refuses the batch size %j, and names the setting",
    (size) => {
      const settings =
        size === undefined
          ? { SCHEDULED_SEND_MAX_LATE_HOURS: "24" }
          : { ...base, SCHEDULED_SEND_BATCH_SIZE: size };
      expect(() => readScheduledSendConfig(settings)).toThrow(/SCHEDULED_SEND_BATCH_SIZE/);
    },
  );

  it("never shows a value in an error", () => {
    expect(() =>
      readScheduledSendConfig({ ...base, SCHEDULED_SEND_MAX_LATE_HOURS: "secret-value" }),
    ).toThrow(/^(?!.*secret-value)/);
  });
});
