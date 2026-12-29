import { describe, expect, it } from "vitest";
import { readBodyCleanupConfig } from "./pipeline-settings.js";

// The settings of the body cleanup (D-109).
const DAY = 24 * 60 * 60 * 1000;

describe("readBodyCleanupConfig", () => {
  it.each([undefined, ""])("is off when BODY_RETENTION_DAYS is %j", (value) => {
    expect(
      readBodyCleanupConfig({
        ...(value === undefined ? {} : { BODY_RETENTION_DAYS: value }),
        BODY_CLEANUP_BATCH_SIZE: "100",
      }),
    ).toBeNull();
  });

  it("is off when nothing is set", () => {
    expect(readBodyCleanupConfig({})).toBeNull();
  });

  it("turns the days into milliseconds and reads the batch size", () => {
    expect(
      readBodyCleanupConfig({ BODY_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "250" }),
    ).toEqual({ retentionMs: 30 * DAY, batchSize: 250 });
    expect(
      readBodyCleanupConfig({ BODY_RETENTION_DAYS: "1", BODY_CLEANUP_BATCH_SIZE: "1" }),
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
      readBodyCleanupConfig({ BODY_RETENTION_DAYS: days, BODY_CLEANUP_BATCH_SIZE: "100" }),
    ).toThrow(/BODY_RETENTION_DAYS/);
  });

  it("refuses a number of days so big that the milliseconds are not safe", () => {
    expect(() =>
      readBodyCleanupConfig({
        BODY_RETENTION_DAYS: "999999999999",
        BODY_CLEANUP_BATCH_SIZE: "100",
      }),
    ).toThrow(/BODY_RETENTION_DAYS is too big/);
  });

  it("needs the batch size when the days are set, and names it", () => {
    expect(() => readBodyCleanupConfig({ BODY_RETENTION_DAYS: "30" })).toThrow(
      "The setting BODY_CLEANUP_BATCH_SIZE is not set.",
    );
    expect(() =>
      readBodyCleanupConfig({ BODY_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "" }),
    ).toThrow("The setting BODY_CLEANUP_BATCH_SIZE is not set.");
  });

  it.each(["0", "-1", "1.5", "many"])("refuses the batch size %j", (size) => {
    expect(() =>
      readBodyCleanupConfig({ BODY_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: size }),
    ).toThrow(/BODY_CLEANUP_BATCH_SIZE/);
  });

  it("does not read the batch size when the cleanup is off, even if it is bad", () => {
    expect(readBodyCleanupConfig({ BODY_CLEANUP_BATCH_SIZE: "nonsense" })).toBeNull();
  });

  it("never puts a value in an error", () => {
    let message = "";
    try {
      readBodyCleanupConfig({ BODY_RETENTION_DAYS: "secret-looking-value" });
    } catch (error) {
      message = String(error);
    }
    expect(message).not.toContain("secret-looking-value");
  });
});
