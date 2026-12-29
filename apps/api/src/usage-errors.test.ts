import { describe, expect, it } from "vitest";
import { statusFor } from "./errors.js";

// The status of the code that the usage route gives (D-104).
describe("the status of the usage codes", () => {
  it("uses 400 for a month that is not a month", () => {
    expect(statusFor("invalid_month")).toBe(400);
  });
});
