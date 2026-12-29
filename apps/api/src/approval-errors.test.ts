import { describe, expect, it } from "vitest";
import { statusFor } from "./errors.js";

// The status of each code that the approval gate gives (D-098).
describe("the status of the approval codes", () => {
  it("uses 404 for a request that is not in the account, the same as every other resource", () => {
    expect(statusFor("approval_not_found")).toBe(404);
  });

  it("uses 409 when an action needs approval first, or the request was decided the other way", () => {
    expect(statusFor("approval_required")).toBe(409);
    expect(statusFor("approval_already_decided")).toBe(409);
  });

  it("uses 400 for a subject or a summary that is not allowed", () => {
    expect(statusFor("invalid_approval")).toBe(400);
  });
});
