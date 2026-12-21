import { describe, expect, it } from "vitest";
import { domainOf, normalizeEmail } from "./email.js";

describe("normalizeEmail", () => {
  it("trims and lower-cases", () => {
    expect(normalizeEmail("  Person@Example.COM ")).toBe("person@example.com");
  });

  it("accepts plus tags and subdomains", () => {
    expect(normalizeEmail("a+tag@mail.example.org")).toBe("a+tag@mail.example.org");
  });

  it.each([
    "",
    "   ",
    "no-at-sign.example.com",
    "two@@example.com",
    "a@b",
    "a b@example.com",
    "a@example..com",
    "a@.example.com",
    "a@example.com.",
  ])("refuses %j", (input) => {
    expect(normalizeEmail(input)).toBeNull();
  });

  it("refuses an address that is too long", () => {
    expect(normalizeEmail(`${"a".repeat(250)}@example.com`)).toBeNull();
  });
});

describe("domainOf", () => {
  it("returns the part after the last @", () => {
    expect(domainOf("person@example.com")).toBe("example.com");
  });
});
