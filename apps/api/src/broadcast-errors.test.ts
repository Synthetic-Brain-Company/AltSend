import { describe, expect, it } from "vitest";
import { statusFor } from "./errors.js";

// The status of each code that broadcast drafts give (D-101).
describe("the status of the broadcast codes", () => {
  it("uses 400 for words that are not allowed", () => {
    expect(statusFor("invalid_broadcast")).toBe(400);
  });

  it("uses 404 for a broadcast that is not there, or is in another account", () => {
    expect(statusFor("broadcast_not_found")).toBe(404);
  });

  it("uses 409 for a broadcast that is not a draft and for a send with nobody to reach", () => {
    expect(statusFor("broadcast_not_draft")).toBe(409);
    expect(statusFor("broadcast_no_recipients")).toBe(409);
  });
});
