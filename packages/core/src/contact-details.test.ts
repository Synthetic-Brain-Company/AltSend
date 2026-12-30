import { describe, expect, it } from "vitest";
import {
  checkContactDetails,
  MAX_ATTRIBUTE_KEY_LENGTH,
  MAX_ATTRIBUTE_VALUE_LENGTH,
  MAX_ATTRIBUTES,
  MAX_NAME_LENGTH,
  mergeAttributes,
  newContactColumns,
} from "./contact-details.js";

// The checks on the details of a contact (D-124). They need no database.

const good = (input: Parameters<typeof checkContactDetails>[0]) => {
  const result = checkContactDetails(input);
  if (!result.ok) throw new Error(`Expected ok, got ${result.error.code}.`);
  return result.details;
};
const bad = (input: Parameters<typeof checkContactDetails>[0]) => {
  const result = checkContactDetails(input);
  if (result.ok) throw new Error("Expected an error.");
  return result.error;
};

describe("checkContactDetails: names", () => {
  it("leaves out what was not sent", () => {
    expect(good({})).toEqual({ firstName: undefined, lastName: undefined, attributes: undefined });
  });

  it("trims a name and keeps null as a removal", () => {
    expect(good({ firstName: "  Ada ", lastName: null })).toMatchObject({
      firstName: "Ada",
      lastName: null,
    });
  });

  it("takes a name of 1 and of the longest length", () => {
    expect(good({ firstName: "A" }).firstName).toBe("A");
    const longest = "a".repeat(MAX_NAME_LENGTH);
    expect(good({ lastName: longest }).lastName).toBe(longest);
  });

  it.each([
    ["an empty name", ""],
    ["a name with only spaces", "   "],
    ["a name that is too long", "a".repeat(MAX_NAME_LENGTH + 1)],
    ["a line break", "Ada\nLovelace"],
    ["a tab", "Ada\tLovelace"],
    ["a null character", "Ada\u0000"],
    ["a right-to-left override", "Ada\u202eLovelace"],
    ["an isolate character", "Ada\u2066"],
    ["a C1 control character", "Ada\u0085"],
  ])("refuses %s, and names the field", (_, value) => {
    expect(bad({ firstName: value })).toMatchObject({ code: "invalid_name", field: "firstName" });
    expect(bad({ lastName: value })).toMatchObject({ code: "invalid_name", field: "lastName" });
  });

  it("counts a name by its characters after the trim", () => {
    expect(good({ firstName: ` ${"a".repeat(MAX_NAME_LENGTH)} ` }).firstName).toHaveLength(
      MAX_NAME_LENGTH,
    );
  });

  it("never puts the value in the message", () => {
    const error = bad({ firstName: `Secret${"x".repeat(MAX_NAME_LENGTH)}` });
    expect(error.message).not.toContain("Secret");
  });
});

describe("checkContactDetails: fields", () => {
  it("takes fields and trims their values", () => {
    expect(good({ attributes: { plan: " pro ", company_size: "10" } }).attributes).toEqual({
      plan: "pro",
      company_size: "10",
    });
  });

  it("keeps null as a removal", () => {
    expect(good({ attributes: { plan: null } }).attributes).toEqual({ plan: null });
  });

  it("takes an empty object, which changes nothing", () => {
    expect(good({ attributes: {} }).attributes).toEqual({});
  });

  it("takes the most fields and refuses one more", () => {
    const many = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "v"]));
    expect(Object.keys(good({ attributes: many(MAX_ATTRIBUTES) }).attributes ?? {})).toHaveLength(
      MAX_ATTRIBUTES,
    );
    expect(bad({ attributes: many(MAX_ATTRIBUTES + 1) })).toMatchObject({
      code: "invalid_attributes",
      field: "attributes",
    });
  });

  it.each([
    "Plan",
    "1plan",
    "_plan",
    "pl an",
    "pl-an",
    "plan.name",
    "",
    "__proto__",
    "constructor ",
    "pläne",
    "a".repeat(MAX_ATTRIBUTE_KEY_LENGTH + 1),
  ])("refuses the field name %j", (key) => {
    expect(bad({ attributes: { [key]: "v" } })).toMatchObject({ code: "invalid_attributes" });
  });

  it("takes a field name of the longest length", () => {
    const key = `a${"b".repeat(MAX_ATTRIBUTE_KEY_LENGTH - 1)}`;
    expect(good({ attributes: { [key]: "v" } }).attributes).toEqual({ [key]: "v" });
  });

  it.each([
    ["an empty value", ""],
    ["a value with only spaces", "  "],
    ["a value that is too long", "v".repeat(MAX_ATTRIBUTE_VALUE_LENGTH + 1)],
    ["a line break", "a\nb"],
    ["a carriage return", "a\rb"],
    ["a right-to-left override", "a\u202eb"],
  ])("refuses %s, and names the field", (_, value) => {
    expect(bad({ attributes: { plan: value } })).toMatchObject({
      code: "invalid_attributes",
      field: "attributes.plan",
    });
  });

  it("takes a value of the longest length", () => {
    const value = "v".repeat(MAX_ATTRIBUTE_VALUE_LENGTH);
    expect(good({ attributes: { plan: value } }).attributes?.plan).toBe(value);
  });

  it("never puts the value or the field name of a bad value in the message", () => {
    const error = bad({ attributes: { plan: `Secret\n${"v".repeat(10)}` } });
    expect(error.message).not.toContain("Secret");
  });

  it("does not let a name or a field change the other: a bad name stops the call", () => {
    expect(bad({ firstName: "", attributes: { plan: "pro" } }).code).toBe("invalid_name");
  });
});

describe("mergeAttributes", () => {
  it("sets, replaces and removes, and leaves the rest", () => {
    expect(
      mergeAttributes({ plan: "free", team: "a" }, { plan: "pro", team: null, city: "Oslo" }).next,
    ).toEqual({ plan: "pro", city: "Oslo" });
  });

  it("changes nothing when there are no changes", () => {
    expect(mergeAttributes({ plan: "free" }, undefined).next).toEqual({ plan: "free" });
    expect(mergeAttributes({ plan: "free" }, {}).next).toEqual({ plan: "free" });
  });

  it("ignores the removal of a field that is not there", () => {
    expect(mergeAttributes({ plan: "free" }, { other: null }).next).toEqual({ plan: "free" });
  });

  it("does not change the object it was given", () => {
    const current = { plan: "free" };
    mergeAttributes(current, { plan: "pro", extra: "x" });
    expect(current).toEqual({ plan: "free" });
  });

  it("refuses a result with more than the most fields, and keeps the old ones", () => {
    const current = Object.fromEntries(
      Array.from({ length: MAX_ATTRIBUTES }, (_, i) => [`k${i}`, "v"]),
    );
    const result = mergeAttributes(current, { extra: "x" });
    expect(result.error).toMatchObject({ code: "invalid_attributes", field: "attributes" });
    expect(result.next).toEqual(current);
  });

  it("allows a swap at the limit: one removed and one added", () => {
    const current = Object.fromEntries(
      Array.from({ length: MAX_ATTRIBUTES }, (_, i) => [`k${i}`, "v"]),
    );
    const result = mergeAttributes(current, { k0: null, extra: "x" });
    expect(result.error).toBeNull();
    expect(Object.keys(result.next)).toHaveLength(MAX_ATTRIBUTES);
  });
});

describe("newContactColumns", () => {
  it("gives null names and no fields when nothing was sent", () => {
    expect(
      newContactColumns({ firstName: undefined, lastName: undefined, attributes: undefined }),
    ).toEqual({ firstName: null, lastName: null, attributes: {} });
  });

  it("drops a removal, because a new contact has nothing to remove", () => {
    expect(
      newContactColumns({ firstName: null, lastName: "Lovelace", attributes: { a: "1", b: null } }),
    ).toEqual({ firstName: null, lastName: "Lovelace", attributes: { a: "1" } });
  });
});
