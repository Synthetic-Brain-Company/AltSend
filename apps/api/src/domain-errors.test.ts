import { describe, expect, it } from "vitest";
import { statusFor } from "./errors.js";

// The status of each code that domain setup gives (D-099).
describe("the status of the domain setup codes", () => {
  it("uses 400 for a name that cannot be a sending domain", () => {
    expect(statusFor("invalid_domain")).toBe(400);
  });

  it("uses 409 for a domain that another account uses", () => {
    expect(statusFor("domain_taken")).toBe(409);
  });

  it("uses 503 when SES or our setup for SES is not working, so a client may try again", () => {
    expect(statusFor("domain_service_unavailable")).toBe(503);
  });
});
