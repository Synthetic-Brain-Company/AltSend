import { describe, expect, it } from "vitest";
import { readAuthSettings } from "./settings.js";

const good = {
  BETTER_AUTH_SECRET: "s".repeat(40),
  AUTH_BASE_URL: "https://api.example.com",
};

describe("AUTH_REQUIRE_EMAIL_CHECK (D-152)", () => {
  it("is off when it is not set, or empty, or false", () => {
    for (const value of [undefined, "", "  ", "false", "FALSE"]) {
      const result = readAuthSettings({ ...good, AUTH_REQUIRE_EMAIL_CHECK: value });
      expect(result.ok, String(value)).toBe(true);
      if (result.ok) expect(result.config.requireEmailCheck, String(value)).toBeUndefined();
    }
  });

  it("is on for true, in any letter case", () => {
    for (const value of ["true", "TRUE", " True "]) {
      const result = readAuthSettings({ ...good, AUTH_REQUIRE_EMAIL_CHECK: value });
      expect(result.ok, value).toBe(true);
      if (result.ok) expect(result.config.requireEmailCheck, value).toBe(true);
    }
  });

  it("refuses any other word, and names the setting and not the value", () => {
    for (const value of ["yes", "on", "enabled-xyz", "tru"]) {
      const result = readAuthSettings({ ...good, AUTH_REQUIRE_EMAIL_CHECK: value });
      expect(result.ok, value).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain("AUTH_REQUIRE_EMAIL_CHECK");
        // "tru" is part of the word "true" in the message, so that value is left out of this line.
        if (value !== "tru") expect(result.reason).not.toContain(value);
      }
    }
  });
});
