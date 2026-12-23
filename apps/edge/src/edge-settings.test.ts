import { describe, expect, it } from "vitest";
import { type EdgeSettings, readEdgeSettings } from "./edge-settings.js";

const good: EdgeSettings = {
  SES_EVENTS_SECRET: "example-long-random-key",
  SES_EVENTS_MAX_BYTES: "262144",
};

describe("readEdgeSettings", () => {
  it("reads the key and the size limit", () => {
    expect(readEdgeSettings(good)).toEqual({ secret: "example-long-random-key", maxBytes: 262144 });
  });

  it.each([undefined, "", "   "])("refuses a key that is %j, and names the setting", (value) => {
    expect(() => readEdgeSettings({ ...good, SES_EVENTS_SECRET: value })).toThrow(
      "The setting SES_EVENTS_SECRET is not set.",
    );
  });

  it.each([undefined, ""])("refuses a size limit that is %j", (value) => {
    expect(() => readEdgeSettings({ ...good, SES_EVENTS_MAX_BYTES: value })).toThrow(
      "The setting SES_EVENTS_MAX_BYTES is not set.",
    );
  });

  it.each(["0", "-5", "1.5", "1e6", "12abc", " 10", "0x10", "9007199254740993"])(
    "refuses the size limit %j, and does not show the value",
    (value) => {
      try {
        readEdgeSettings({ ...good, SES_EVENTS_MAX_BYTES: value });
        throw new Error("This should be refused.");
      } catch (error) {
        expect(String(error)).toContain("The setting SES_EVENTS_MAX_BYTES must be a whole number");
        expect(String(error)).not.toContain(`(${value})`);
      }
    },
  );

  it("never shows the key in an error", () => {
    try {
      readEdgeSettings({ SES_EVENTS_SECRET: "super-secret-value-123", SES_EVENTS_MAX_BYTES: "0" });
    } catch (error) {
      expect(String(error)).not.toContain("super-secret-value-123");
    }
  });
});
