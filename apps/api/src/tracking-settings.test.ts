import { describe, expect, it } from "vitest";
import { readTrackingSettings } from "./tracking-settings.js";

describe("readTrackingSettings", () => {
  it("gives the defaults when nothing is set", () => {
    expect(readTrackingSettings({})).toEqual({ minSecondsAfterSend: 10, networks: ["apple"] });
  });

  it("reads both settings", () => {
    expect(
      readTrackingSettings({
        TRACKING_MACHINE_MIN_SECONDS: "20",
        TRACKING_MACHINE_NETWORKS: "Apple, Example Proxy",
      }),
    ).toEqual({ minSecondsAfterSend: 20, networks: ["apple", "example proxy"] });
  });

  it("names the setting for a bad value, and never shows the value", () => {
    expect(() => readTrackingSettings({ TRACKING_MACHINE_MIN_SECONDS: "soon" })).toThrow(
      /TRACKING_MACHINE_MIN_SECONDS/,
    );
    expect(() => readTrackingSettings({ TRACKING_MACHINE_NETWORKS: "a,,b" })).toThrow(
      /TRACKING_MACHINE_NETWORKS/,
    );
    try {
      readTrackingSettings({ TRACKING_MACHINE_MIN_SECONDS: "soon" });
    } catch (error) {
      expect(String(error)).not.toContain("soon");
    }
  });
});
