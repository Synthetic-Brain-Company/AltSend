import { describe, expect, it } from "vitest";
import { checkReplyTo, checkTags, MAX_TAG_LENGTH, MAX_TAGS } from "./email-options.js";

describe("checkReplyTo", () => {
  it("keeps one plain address, in lower case and trimmed", () => {
    expect(checkReplyTo("  Help@Example.COM ")).toEqual({ ok: true, value: "help@example.com" });
  });

  it("accepts an address on a free-mailbox site, because a reply-to never sends", () => {
    expect(checkReplyTo("someone@gmail.com")).toEqual({ ok: true, value: "someone@gmail.com" });
  });

  it.each([
    "",
    "no-at-sign",
    "Name <a@example.com>",
    "a@example.com, b@example.org",
    "a@example.com\r\nBcc: b@example.org",
  ])("refuses %j with invalid_reply_to and names the field", (value) => {
    expect(checkReplyTo(value)).toMatchObject({
      ok: false,
      error: { code: "invalid_reply_to", field: "replyTo" },
    });
  });
});

describe("checkTags", () => {
  it("keeps good tags in the order given", () => {
    expect(checkTags(["receipt", "Order_1", "v1.2", "a-b"])).toEqual({
      ok: true,
      value: ["receipt", "Order_1", "v1.2", "a-b"],
    });
  });

  it("keeps a repeated tag once", () => {
    expect(checkTags(["a", "b", "a"])).toEqual({ ok: true, value: ["a", "b"] });
  });

  it("treats a different case as a different tag", () => {
    expect(checkTags(["Receipt", "receipt"])).toEqual({ ok: true, value: ["Receipt", "receipt"] });
  });

  it("accepts an empty list", () => {
    expect(checkTags([])).toEqual({ ok: true, value: [] });
  });

  it("accepts exactly the most tags and the longest tag", () => {
    const longest = "a".repeat(MAX_TAG_LENGTH);
    const many = Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`);
    expect(checkTags(many)).toEqual({ ok: true, value: many });
    expect(checkTags([longest])).toEqual({ ok: true, value: [longest] });
  });

  it("refuses one tag more than the most, counted after repeats are dropped", () => {
    const many = Array.from({ length: MAX_TAGS + 1 }, (_, i) => `t${i}`);
    expect(checkTags(many)).toMatchObject({ ok: false, error: { code: "invalid_tags" } });
    expect(checkTags([...many.slice(0, MAX_TAGS), "t0"])).toMatchObject({ ok: true });
  });

  it.each([
    ["an empty tag", ""],
    ["a tag that is too long", "a".repeat(MAX_TAG_LENGTH + 1)],
    ["a space", "two words"],
    ["an address", "person@example.org"],
    ["a first character that is a dot", ".hidden"],
    ["a first character that is a dash", "-x"],
    ["a line break", "a\nb"],
    ["a comma", "a,b"],
    ["a non-English letter", "café"],
  ])("refuses %s", (_name, tag) => {
    expect(checkTags([tag])).toMatchObject({
      ok: false,
      error: { code: "invalid_tags", field: "tags" },
    });
  });

  it("never puts the tag in the error", () => {
    const result = checkTags(["person@example.org"]);
    expect(JSON.stringify(result)).not.toContain("person@example.org");
  });
});
