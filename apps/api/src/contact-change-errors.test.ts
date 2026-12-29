import { describe, expect, it } from "vitest";
import { statusFor } from "./errors.js";

// The status of each code that contact changes give (D-102).
describe("the status of the contact change codes", () => {
  it("uses 400 for an import that is empty or too long", () => {
    expect(statusFor("invalid_import")).toBe(400);
  });

  it("uses 409 for a contact that has history and cannot be deleted", () => {
    expect(statusFor("contact_has_history")).toBe(409);
  });
});
