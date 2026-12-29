import { describe, expect, it } from "vitest";
import { statusFor } from "./errors.js";

// The status of each code that key control gives (D-100).
describe("the status of the key control codes", () => {
  it("uses 403 for a paused key: the key is known, and a person has to free it", () => {
    expect(statusFor("key_paused")).toBe(403);
  });

  it("uses 429 for a key that reached its daily limit, so a client knows to wait", () => {
    expect(statusFor("key_limit_reached")).toBe(429);
  });

  it("uses 400 for a mode or a limit that is not allowed", () => {
    expect(statusFor("invalid_approval_mode")).toBe(400);
    expect(statusFor("invalid_key_limit")).toBe(400);
  });
});
