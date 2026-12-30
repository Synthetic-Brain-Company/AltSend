import { describe, expect, it } from "vitest";
import { readWordsCleanupConfig } from "./pipeline-settings.js";

// The setting of the words cleanup (D-128). It is off until the days are set.
const DAY = 24 * 60 * 60 * 1000;

describe("readWordsCleanupConfig", () => {
  it.each([undefined, ""])("is off when the days are %j, even with a batch size", (days) => {
    expect(
      readWordsCleanupConfig({
        ...(days === undefined ? {} : { MARKETING_WORDS_RETENTION_DAYS: days }),
        BODY_CLEANUP_BATCH_SIZE: "10",
      }),
    ).toBeNull();
  });

  it("gives the retention in milliseconds and the batch size", () => {
    expect(
      readWordsCleanupConfig({
        MARKETING_WORDS_RETENTION_DAYS: "90",
        BODY_CLEANUP_BATCH_SIZE: "25",
      }),
    ).toEqual({ retentionMs: 90 * DAY, batchSize: 25 });
  });

  it("does not read the days of the body cleanup", () => {
    expect(
      readWordsCleanupConfig({ BODY_RETENTION_DAYS: "30", BODY_CLEANUP_BATCH_SIZE: "25" }),
    ).toBeNull();
  });

  it.each(["0", "-5", "1.5", "ten", "1e3", " 7", "07 "])(
    "refuses %j, names the setting and never shows the value",
    (days) => {
      let message = "";
      try {
        readWordsCleanupConfig({
          MARKETING_WORDS_RETENTION_DAYS: days,
          BODY_CLEANUP_BATCH_SIZE: "10",
        });
      } catch (error) {
        message = error instanceof Error ? error.message : "";
      }
      expect(message).toContain("MARKETING_WORDS_RETENTION_DAYS");
      expect(message).not.toContain(`"${days}"`);
    },
  );

  it("refuses a number of days that is too big", () => {
    expect(() =>
      readWordsCleanupConfig({
        MARKETING_WORDS_RETENTION_DAYS: "9".repeat(15),
        BODY_CLEANUP_BATCH_SIZE: "10",
      }),
    ).toThrow(/MARKETING_WORDS_RETENTION_DAYS is too big/);
  });

  it.each([undefined, "", "0", "x"])("needs a good batch size when it is on (%j)", (size) => {
    expect(() =>
      readWordsCleanupConfig({
        MARKETING_WORDS_RETENTION_DAYS: "90",
        ...(size === undefined ? {} : { BODY_CLEANUP_BATCH_SIZE: size }),
      }),
    ).toThrow(/BODY_CLEANUP_BATCH_SIZE/);
  });
});
