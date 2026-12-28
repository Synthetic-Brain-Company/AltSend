import { describe, expect, it } from "vitest";
import { readUnsubscribeSettings } from "./unsubscribe-settings.js";

// Made-up values.
const SECRET = "example-secret-0123456789-abcdefghijkl";
const OLD = "old-example-secret-9876543210-zyxwvutsr";

describe("readUnsubscribeSettings", () => {
  it("reads the secret, with no old secrets", () => {
    expect(readUnsubscribeSettings({ UNSUBSCRIBE_SECRET: SECRET })).toEqual({
      secret: SECRET,
      previousSecrets: [],
    });
  });

  it("treats an empty list setting as no old secrets", () => {
    expect(
      readUnsubscribeSettings({ UNSUBSCRIBE_SECRET: SECRET, UNSUBSCRIBE_PREVIOUS_SECRETS: "" }),
    ).toEqual({ secret: SECRET, previousSecrets: [] });
  });

  it("reads a JSON list of old secrets, in order", () => {
    expect(
      readUnsubscribeSettings({
        UNSUBSCRIBE_SECRET: SECRET,
        UNSUBSCRIBE_PREVIOUS_SECRETS: JSON.stringify([OLD, `${OLD}-2`]),
      }),
    ).toEqual({ secret: SECRET, previousSecrets: [OLD, `${OLD}-2`] });
  });

  it.each([undefined, ""])("refuses a missing secret (%j) and names the setting", (value) => {
    expect(() => readUnsubscribeSettings({ UNSUBSCRIBE_SECRET: value })).toThrow(
      "The setting UNSUBSCRIBE_SECRET is not set",
    );
  });

  it("refuses a short secret, and the message does not hold it", () => {
    const short = "short-secret-123";
    try {
      readUnsubscribeSettings({ UNSUBSCRIBE_SECRET: short });
      throw new Error("This should be refused.");
    } catch (error) {
      expect(String(error)).toContain("at least 32 characters");
      expect(String(error)).not.toContain(short);
    }
  });

  it("refuses a short old secret, and the message does not hold it", () => {
    const short = "old-short-123";
    try {
      readUnsubscribeSettings({
        UNSUBSCRIBE_SECRET: SECRET,
        UNSUBSCRIBE_PREVIOUS_SECRETS: JSON.stringify([short]),
      });
      throw new Error("This should be refused.");
    } catch (error) {
      expect(String(error)).toContain("An old unsubscribe secret");
      expect(String(error)).not.toContain(short);
    }
  });

  it.each([
    ["text that is not JSON", `not json ${OLD}`],
    ["JSON that is not a list", JSON.stringify({ secret: OLD })],
    ["a list with a number", JSON.stringify([OLD, 5])],
    ["a plain text value", JSON.stringify(OLD)],
  ])("refuses %s, names the setting, and never repeats the value", (_name, value) => {
    try {
      readUnsubscribeSettings({ UNSUBSCRIBE_SECRET: SECRET, UNSUBSCRIBE_PREVIOUS_SECRETS: value });
      throw new Error("This should be refused.");
    } catch (error) {
      expect(String(error)).toContain("UNSUBSCRIBE_PREVIOUS_SECRETS");
      expect(String(error)).not.toContain(OLD);
    }
  });
});
