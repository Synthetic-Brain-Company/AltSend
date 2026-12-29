import { describe, expect, it } from "vitest";
import { readUsageSettings } from "./usage-settings.js";

describe("readUsageSettings", () => {
  it("gives no limit when the setting is not there or is empty", () => {
    expect(readUsageSettings({})).toEqual({ activeContactsLimit: null });
    expect(readUsageSettings({ ACTIVE_CONTACTS_LIMIT: undefined })).toEqual({
      activeContactsLimit: null,
    });
    expect(readUsageSettings({ ACTIVE_CONTACTS_LIMIT: "" })).toEqual({ activeContactsLimit: null });
  });

  it("reads a whole number, and 0 is a limit", () => {
    expect(readUsageSettings({ ACTIVE_CONTACTS_LIMIT: "1000" })).toEqual({
      activeContactsLimit: 1000,
    });
    expect(readUsageSettings({ ACTIVE_CONTACTS_LIMIT: "0" })).toEqual({ activeContactsLimit: 0 });
  });

  it.each(["abc", "-1", "1.5", " 5", "5 ", "1e3", "99999999999999999999", "0x10"])(
    "refuses %j, names the setting and does not show the value",
    (value) => {
      let message = "";
      try {
        readUsageSettings({ ACTIVE_CONTACTS_LIMIT: value });
      } catch (error) {
        message = error instanceof Error ? error.message : "";
      }
      expect(message).toContain("ACTIVE_CONTACTS_LIMIT");
      expect(message.startsWith("The setting ")).toBe(true);
      expect(message).not.toContain(`"${value}"`);
    },
  );
});
