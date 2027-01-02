import { describe, expect, it } from "vitest";
import { readSystemMailSettings } from "./system-mail-settings.js";

const ID = `acc_${"a".repeat(24)}`;

describe("readSystemMailSettings (D-152)", () => {
  it("is off when neither setting is set", () => {
    for (const settings of [{}, { SYSTEM_MAIL_ACCOUNT_ID: "", SYSTEM_MAIL_FROM: " " }]) {
      expect(readSystemMailSettings(settings)).toEqual({ ok: true, config: null });
    }
  });

  it("reads a good pair", () => {
    expect(
      readSystemMailSettings({
        SYSTEM_MAIL_ACCOUNT_ID: ID,
        SYSTEM_MAIL_FROM: "no-reply@example.com",
      }),
    ).toEqual({ ok: true, config: { accountId: ID, from: "no-reply@example.com" } });
  });

  it("refuses one setting without the other, and names both", () => {
    for (const settings of [
      { SYSTEM_MAIL_ACCOUNT_ID: ID },
      { SYSTEM_MAIL_FROM: "no-reply@example.com" },
    ]) {
      const result = readSystemMailSettings(settings);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain("SYSTEM_MAIL_ACCOUNT_ID");
        expect(result.reason).toContain("SYSTEM_MAIL_FROM");
      }
    }
  });

  it("refuses an account ID that is not one", () => {
    for (const bad of ["acc_short", `usr_${"a".repeat(24)}`, `acc_${"a".repeat(25)}`, "x"]) {
      const result = readSystemMailSettings({
        SYSTEM_MAIL_ACCOUNT_ID: bad,
        SYSTEM_MAIL_FROM: "no-reply@example.com",
      });
      expect(result.ok, bad).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain("SYSTEM_MAIL_ACCOUNT_ID");
        expect(result.reason).not.toContain(bad);
      }
    }
  });

  it("refuses a from address that is not one plain address", () => {
    for (const bad of [
      "Name <a@example.com>",
      "a@example",
      "a b@example.com",
      "not an address",
      "a@@example.com",
    ]) {
      const result = readSystemMailSettings({ SYSTEM_MAIL_ACCOUNT_ID: ID, SYSTEM_MAIL_FROM: bad });
      expect(result.ok, bad).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain("SYSTEM_MAIL_FROM");
        expect(result.reason).not.toContain(bad);
      }
    }
  });

  it("trims spaces around the values", () => {
    expect(
      readSystemMailSettings({
        SYSTEM_MAIL_ACCOUNT_ID: ` ${ID} `,
        SYSTEM_MAIL_FROM: " no-reply@example.com ",
      }),
    ).toEqual({ ok: true, config: { accountId: ID, from: "no-reply@example.com" } });
  });
});
