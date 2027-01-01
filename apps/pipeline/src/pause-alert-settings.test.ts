import { describe, expect, it } from "vitest";
import { readPauseAlertConfig } from "./pipeline-settings.js";

// The settings of the pause alert job (D-148). It is off until PAUSE_ALERT_FROM is set.

const on = { PAUSE_ALERT_FROM: "alerts@example.com", PAUSE_ALERT_BATCH_SIZE: "20" };

describe("readPauseAlertConfig", () => {
  it.each([{}, { PAUSE_ALERT_FROM: "" }])("is off when the address is not set: %j", (settings) => {
    // Nothing else is read, so a bad batch size cannot stop a job that is off.
    expect(readPauseAlertConfig({ ...settings, PAUSE_ALERT_BATCH_SIZE: "bad" })).toBeNull();
  });

  it("reads the address and the batch size", () => {
    expect(readPauseAlertConfig(on)).toEqual({ from: "alerts@example.com", limit: 20 });
  });

  it("reads the name and the dashboard address when they are set", () => {
    expect(
      readPauseAlertConfig({
        ...on,
        PAUSE_ALERT_FROM_NAME: "Example Alerts",
        PAUSE_ALERT_DASHBOARD_URL: "https://app.example.com/streams",
      }),
    ).toEqual({
      from: "alerts@example.com",
      limit: 20,
      fromName: "Example Alerts",
      dashboardUrl: "https://app.example.com/streams",
    });
  });

  it("treats an empty name and an empty dashboard address as not set", () => {
    expect(
      readPauseAlertConfig({ ...on, PAUSE_ALERT_FROM_NAME: "", PAUSE_ALERT_DASHBOARD_URL: "" }),
    ).toEqual({ from: "alerts@example.com", limit: 20 });
  });

  it.each([
    "alerts",
    "alerts@example",
    "Example <alerts@example.com>",
    "a@example.com, b@example.com",
    "a b@example.com",
    "@example.com",
    "<alerts@example.com>",
    "alerts@example.com>",
  ])(
    "refuses the address %j, with one message that names the setting and not the value",
    (from) => {
      // The same text for every bad value, so nothing of the value can be in it.
      expect(() => readPauseAlertConfig({ ...on, PAUSE_ALERT_FROM: from })).toThrow(
        "The setting PAUSE_ALERT_FROM must be one plain email address, such as alerts@example.com. Fix it, or remove it to keep the pause alert off.",
      );
    },
  );

  it("needs a batch size when the job is on", () => {
    expect(() => readPauseAlertConfig({ PAUSE_ALERT_FROM: "alerts@example.com" })).toThrow(
      "The setting PAUSE_ALERT_BATCH_SIZE is not set.",
    );
  });

  it.each(["0", "-1", "1.5", "many", "1e3", " 5"])("refuses the batch size %j", (size) => {
    expect(() => readPauseAlertConfig({ ...on, PAUSE_ALERT_BATCH_SIZE: size })).toThrow(
      /PAUSE_ALERT_BATCH_SIZE/,
    );
  });

  it.each([
    "http://app.example.com",
    "app.example.com",
    "not a url",
    "https://app example.com",
    "javascript:alert(1)",
    "ftp://app.example.com",
  ])(
    "refuses the dashboard address %j, with one message that names the setting and not the value",
    (url) => {
      expect(() => readPauseAlertConfig({ ...on, PAUSE_ALERT_DASHBOARD_URL: url })).toThrow(
        "The setting PAUSE_ALERT_DASHBOARD_URL must be a web address that starts with https://. Fix it, or remove it to send the alert with no link.",
      );
    },
  );
});
