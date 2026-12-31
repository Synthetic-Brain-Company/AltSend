import { describe, expect, it } from "vitest";
import { readTrackingEnabled } from "./marketing-settings.js";

describe("readTrackingEnabled", () => {
  it.each([undefined, "", "false"])("is off for %j, which is the default", (value) => {
    expect(readTrackingEnabled({ TRACKING_ENABLED: value })).toBe(false);
  });

  it("is on for true", () => {
    expect(readTrackingEnabled({ TRACKING_ENABLED: "true" })).toBe(true);
  });

  it.each(["TRUE", "True", "yes", "1", "on", " true", "true ", "0", "no"])(
    "refuses %j, names the setting and does not show the value",
    (value) => {
      expect(() => readTrackingEnabled({ TRACKING_ENABLED: value })).toThrow(/TRACKING_ENABLED/);
      try {
        readTrackingEnabled({ TRACKING_ENABLED: value });
      } catch (error) {
        expect(String(error)).not.toContain(`"${value}"`);
      }
    },
  );
});
