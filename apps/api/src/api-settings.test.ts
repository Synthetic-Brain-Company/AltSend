import { describe, expect, it } from "vitest";
import { readApiSettings } from "./api-settings.js";

describe("readApiSettings", () => {
  it("reads a whole number of bytes", () => {
    expect(readApiSettings({ MAX_REQUEST_BYTES: "1048576" })).toEqual({ maxRequestBytes: 1048576 });
  });

  it("has no default: a missing or empty setting is an error that names it", () => {
    for (const value of [undefined, ""]) {
      expect(() => readApiSettings({ MAX_REQUEST_BYTES: value })).toThrow(
        "The setting MAX_REQUEST_BYTES is not set.",
      );
    }
  });

  it.each(["0", "-5", "1.5", "1e6", "12abc", " 10", "10 ", "0x10", "9007199254740993", "NaN"])(
    "refuses %s, and does not show the value",
    (value) => {
      try {
        readApiSettings({ MAX_REQUEST_BYTES: value });
        throw new Error("This should be refused.");
      } catch (error) {
        const text = String(error);
        expect(text).toContain("The setting MAX_REQUEST_BYTES must be a whole number");
        expect(text).not.toContain(value.trim() === "" ? "~~" : `${value} `);
        expect(text).not.toContain(`(${value})`);
      }
    },
  );
});
