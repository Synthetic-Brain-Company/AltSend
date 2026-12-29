import { describe, expect, it } from "vitest";
import { statusFor } from "./errors.js";

// The status of each code that lists give (D-103).
describe("the status of the list codes", () => {
  it("uses 400 for a name that is not allowed and for a bad add call", () => {
    expect(statusFor("invalid_list")).toBe(400);
    expect(statusFor("invalid_list_members")).toBe(400);
  });

  it("uses 404 for a list that is not there, or is in another account", () => {
    expect(statusFor("list_not_found")).toBe(404);
  });

  it("uses 409 for a name that is taken and for a list that a broadcast uses", () => {
    expect(statusFor("list_name_taken")).toBe(409);
    expect(statusFor("list_in_use")).toBe(409);
  });
});
