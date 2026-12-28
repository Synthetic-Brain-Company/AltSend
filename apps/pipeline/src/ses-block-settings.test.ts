import { describe, expect, it } from "vitest";
import { readSesBlockErrorTypes } from "./pipeline-settings.js";

describe("readSesBlockErrorTypes", () => {
  it("reads one name", () => {
    expect(readSesBlockErrorTypes({ SES_BLOCK_ERROR_TYPES: "AccountSuspendedException" })).toEqual([
      "AccountSuspendedException",
    ]);
  });

  it("reads a list, in order, and trims spaces around each name", () => {
    expect(
      readSesBlockErrorTypes({
        SES_BLOCK_ERROR_TYPES: "AccountSuspendedException , SendingPausedException,Another",
      }),
    ).toEqual(["AccountSuspendedException", "SendingPausedException", "Another"]);
  });

  it("lists a repeated name once", () => {
    expect(readSesBlockErrorTypes({ SES_BLOCK_ERROR_TYPES: "Same,Other,Same" })).toEqual([
      "Same",
      "Other",
    ]);
  });

  it("refuses a missing setting, with no default", () => {
    expect(() => readSesBlockErrorTypes({})).toThrow(
      "The setting SES_BLOCK_ERROR_TYPES is not set.",
    );
  });

  it("refuses an empty setting", () => {
    expect(() => readSesBlockErrorTypes({ SES_BLOCK_ERROR_TYPES: "" })).toThrow(
      "The setting SES_BLOCK_ERROR_TYPES is not set.",
    );
  });

  it.each([
    ["a name with a space inside", "Account Suspended"],
    ["an empty name between commas", "First,,Second"],
    ["a trailing comma", "First,"],
    ["a name with a number", "Error404"],
    ["a name with a dash", "Not-Plain"],
    ["only a comma", ","],
    ["a name that is too long", "A".repeat(81)],
  ])("refuses %s, and the message is fixed text that never shows the value", (_name, value) => {
    let message = "";
    try {
      readSesBlockErrorTypes({ SES_BLOCK_ERROR_TYPES: value });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toBe(
      "The setting SES_BLOCK_ERROR_TYPES must be plain error names separated by commas, such as AccountSuspendedException,SendingPausedException. Fix it.",
    );
  });

  it("accepts the longest plain name", () => {
    expect(readSesBlockErrorTypes({ SES_BLOCK_ERROR_TYPES: "A".repeat(80) })).toHaveLength(1);
  });
});
