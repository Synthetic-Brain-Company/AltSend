import { describe, expect, it } from "vitest";
import { readAuthSettings } from "./settings.js";

// The setting of who may sign up (D-154).
const GOOD = {
  BETTER_AUTH_SECRET: "s".repeat(32),
  AUTH_BASE_URL: "https://api.example.com",
};

describe("AUTH_SIGN_UP", () => {
  it("is open by default, and the field is not there", () => {
    for (const value of [undefined, "", "  ", "open", "OPEN", " open "]) {
      const read = readAuthSettings({
        ...GOOD,
        ...(value === undefined ? {} : { AUTH_SIGN_UP: value }),
      });
      expect(read.ok, String(value)).toBe(true);
      if (read.ok) expect("inviteOnlySignUp" in read.config, String(value)).toBe(false);
    }
  });

  it("reads invite_only in any case", () => {
    for (const value of ["invite_only", "INVITE_ONLY", " Invite_Only "]) {
      const read = readAuthSettings({ ...GOOD, AUTH_SIGN_UP: value });
      expect(read.ok, value).toBe(true);
      if (read.ok) expect(read.config.inviteOnlySignUp, value).toBe(true);
    }
  });

  it("refuses any other word, and names the setting but not the value", () => {
    for (const value of ["closed", "invite-only", "true", "secret-word", "invite only"]) {
      const read = readAuthSettings({ ...GOOD, AUTH_SIGN_UP: value });
      expect(read.ok, value).toBe(false);
      if (!read.ok) {
        expect(read.reason).toContain("AUTH_SIGN_UP");
        expect(read.reason).not.toContain(value);
      }
    }
  });

  it("works together with the email check", () => {
    const read = readAuthSettings({
      ...GOOD,
      AUTH_SIGN_UP: "invite_only",
      AUTH_REQUIRE_EMAIL_CHECK: "true",
    });
    expect(read).toMatchObject({
      ok: true,
      config: { inviteOnlySignUp: true, requireEmailCheck: true },
    });
  });
});
