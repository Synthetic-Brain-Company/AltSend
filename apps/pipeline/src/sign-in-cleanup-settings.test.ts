import { describe, expect, it } from "vitest";
import { readSignInCleanupConfig } from "./pipeline-settings.js";

// The settings of the sign-in clean-up (D-154).
const DAY = 24 * 60 * 60 * 1000;

describe("readSignInCleanupConfig", () => {
  it.each([undefined, ""])("is off when SIGN_IN_RETENTION_DAYS is %j", (value) => {
    expect(
      readSignInCleanupConfig({
        ...(value === undefined ? {} : { SIGN_IN_RETENTION_DAYS: value }),
        BODY_CLEANUP_BATCH_SIZE: "100",
      }),
    ).toBeNull();
  });

  it("is off when nothing is set, and is not turned on by the body setting alone", () => {
    expect(readSignInCleanupConfig({})).toBeNull();
    expect(
      readSignInCleanupConfig({ BODY_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "100" }),
    ).toBeNull();
  });

  it("turns the days into milliseconds and reads the batch size", () => {
    expect(
      readSignInCleanupConfig({ SIGN_IN_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "250" }),
    ).toEqual({ retentionMs: 30 * DAY, batchSize: 250 });
    expect(
      readSignInCleanupConfig({ SIGN_IN_RETENTION_DAYS: "1", BODY_CLEANUP_BATCH_SIZE: "1" }),
    ).toEqual({ retentionMs: DAY, batchSize: 1 });
  });

  it.each([
    "0",
    "-5",
    "1.5",
    "ten",
    "30 days",
    "1e3",
    " 30",
    "30 ",
    "0x10",
    "99999999999999999999",
  ])("refuses the days %j, and names the setting", (days) => {
    expect(() =>
      readSignInCleanupConfig({ SIGN_IN_RETENTION_DAYS: days, BODY_CLEANUP_BATCH_SIZE: "100" }),
    ).toThrow(/SIGN_IN_RETENTION_DAYS/);
  });

  it("refuses a number of days so big that the milliseconds are not safe", () => {
    expect(() =>
      readSignInCleanupConfig({
        SIGN_IN_RETENTION_DAYS: "999999999999",
        BODY_CLEANUP_BATCH_SIZE: "100",
      }),
    ).toThrow(/SIGN_IN_RETENTION_DAYS is too big/);
  });

  it("needs the batch size when the days are set, and names it", () => {
    expect(() => readSignInCleanupConfig({ SIGN_IN_RETENTION_DAYS: "30" })).toThrow(
      "The setting BODY_CLEANUP_BATCH_SIZE is not set.",
    );
    expect(() =>
      readSignInCleanupConfig({ SIGN_IN_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "0" }),
    ).toThrow(/BODY_CLEANUP_BATCH_SIZE/);
  });

  it("never shows a value in an error", () => {
    expect(() =>
      readSignInCleanupConfig({
        SIGN_IN_RETENTION_DAYS: "secret-word",
        BODY_CLEANUP_BATCH_SIZE: "100",
      }),
    ).toThrow(/^(?!.*secret-word)/);
  });
});
