import { describe, expect, it } from "vitest";
import {
  fillPlaceholders,
  MAX_FALLBACK_LENGTH,
  MAX_PLACEHOLDER_NAME_LENGTH,
  readPlaceholders,
} from "./template.js";

// The placeholders of an email (D-125). The engine has no I/O, so these tests need no setup.

describe("readPlaceholders", () => {
  it("finds no placeholder in a plain text, and in an empty one", () => {
    expect(readPlaceholders("Hello there")).toEqual({ ok: true, placeholders: [] });
    expect(readPlaceholders("")).toEqual({ ok: true, placeholders: [] });
  });

  it("reads a name, a name with a fallback, and spaces around them, in order", () => {
    expect(readPlaceholders("Hi {{firstName}}, {{ plan | free }} and {{x|}}")).toEqual({
      ok: true,
      placeholders: [
        { name: "firstName", fallback: null },
        { name: "plan", fallback: "free" },
        { name: "x", fallback: "" },
      ],
    });
  });

  it("reads the same name twice as two placeholders", () => {
    const result = readPlaceholders("{{a}} {{a|b}}");
    expect(result).toEqual({
      ok: true,
      placeholders: [
        { name: "a", fallback: null },
        { name: "a", fallback: "b" },
      ],
    });
  });

  it.each([
    ["{{firstName", "not_closed"],
    ["Hi {{firstName} there", "not_closed"],
    ["Hi {{ ", "not_closed"],
    ["{{{{a}}", "not_closed"],
    ["{{}}", "bad_name"],
    ["{{  }}", "bad_name"],
    ["{{1abc}}", "bad_name"],
    ["{{first name}}", "bad_name"],
    ["{{first-name}}", "bad_name"],
    ["{{ä}}", "bad_name"],
    ["{{__proto__}}", "bad_name"],
    ["{{|there}}", "bad_name"],
    [`{{${"a".repeat(MAX_PLACEHOLDER_NAME_LENGTH + 1)}}}`, "bad_name"],
    [`{{a|${"b".repeat(MAX_FALLBACK_LENGTH + 1)}}}`, "bad_fallback"],
    ["{{a|b|c}}", "bad_fallback"],
    ["{{a|b\nc}}", "bad_fallback"],
    ["{{a|b\u202ec}}", "bad_fallback"],
  ])("refuses %j as %s", (text, problem) => {
    expect(readPlaceholders(text)).toEqual({ ok: false, problem });
  });

  it("takes the longest name and the longest fallback", () => {
    const name = "a".repeat(MAX_PLACEHOLDER_NAME_LENGTH);
    const fallback = "b".repeat(MAX_FALLBACK_LENGTH);
    expect(readPlaceholders(`{{${name}|${fallback}}}`)).toEqual({
      ok: true,
      placeholders: [{ name, fallback }],
    });
  });

  it("does not mind a closing pair of braces alone, as in minified CSS", () => {
    expect(readPlaceholders("@media x{a{color:red}}")).toEqual({ ok: true, placeholders: [] });
  });

  it("reads three braces as one placeholder with a brace around it", () => {
    expect(readPlaceholders("{{{a}}}")).toEqual({
      ok: true,
      placeholders: [{ name: "a", fallback: null }],
    });
  });
});

describe("fillPlaceholders", () => {
  it("fills a value, and uses the fallback when there is none", () => {
    expect(fillPlaceholders("Hi {{firstName|there}}!", { firstName: "Ada" }, "text")).toBe(
      "Hi Ada!",
    );
    expect(fillPlaceholders("Hi {{firstName|there}}!", {}, "text")).toBe("Hi there!");
  });

  it("uses the fallback for an empty value", () => {
    expect(fillPlaceholders("Hi {{firstName|there}}!", { firstName: "" }, "text")).toBe(
      "Hi there!",
    );
  });

  it("writes nothing for a name with no value and no fallback", () => {
    expect(fillPlaceholders("Hi {{firstName}}!", {}, "text")).toBe("Hi !");
  });

  it("fills the same name every time it is used", () => {
    expect(fillPlaceholders("{{a}}-{{a}}-{{ a | x }}", { a: "1" }, "text")).toBe("1-1-1");
  });

  it("leaves a text with no placeholder as it is", () => {
    const text = "No placeholder here.\n{ a } and {b}";
    expect(fillPlaceholders(text, { a: "x" }, "text")).toBe(text);
  });

  it("gives back a text that is not valid as it is, so a typo is not half filled", () => {
    expect(fillPlaceholders("Hi {{firstName}} and {{oops", { firstName: "Ada" }, "text")).toBe(
      "Hi {{firstName}} and {{oops",
    );
  });

  it("does not fill a value that has a placeholder in it again", () => {
    expect(fillPlaceholders("{{a}}", { a: "{{b}}", b: "no" }, "text")).toBe("{{b}}");
  });

  it("does not take a name from the prototype of the values", () => {
    expect(fillPlaceholders("{{constructor|none}} {{toString|none}}", {}, "text")).toBe(
      "none none",
    );
    // A name that starts with "_" is not a name, so this text is not valid and stays as it is.
    expect(fillPlaceholders("{{__proto__|none}}", {}, "text")).toBe("{{__proto__|none}}");
  });

  it("uses a value that is the name of an own key such as hasOwnProperty", () => {
    expect(fillPlaceholders("{{hasOwnProperty}}", { hasOwnProperty: "yes" }, "text")).toBe("yes");
  });

  it("is case sensitive for names", () => {
    expect(fillPlaceholders("{{FirstName|x}}", { firstName: "Ada" }, "text")).toBe("x");
  });

  it("writes the value as it is in text mode", () => {
    expect(fillPlaceholders("{{a}}", { a: `<b>"&'` }, "text")).toBe(`<b>"&'`);
  });

  it("turns HTML characters into entities in html mode, in a value and in a fallback", () => {
    expect(fillPlaceholders("<p>{{a}}</p>", { a: `<script>"x"&'y'</script>` }, "html")).toBe(
      "<p>&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;</p>",
    );
    expect(fillPlaceholders("<p>{{a|<i>&</i>}}</p>", {}, "html")).toBe(
      "<p>&lt;i&gt;&amp;&lt;/i&gt;</p>",
    );
  });

  it("does not turn the text around a placeholder into entities", () => {
    expect(fillPlaceholders('<a href="x">{{a}}</a>', { a: "b" }, "html")).toBe('<a href="x">b</a>');
  });

  it("turns line breaks and direction characters into spaces in line mode", () => {
    expect(fillPlaceholders("Hi {{a}}", { a: "x\r\nBcc: y\u202ez\u0000" }, "line")).toBe(
      "Hi x  Bcc: y z ",
    );
  });

  it("keeps a value as it is in line mode when it is plain", () => {
    expect(fillPlaceholders("Hi {{a}}", { a: "Ada <3 & co" }, "line")).toBe("Hi Ada <3 & co");
  });

  it("does the same for the same input", () => {
    const run = () => fillPlaceholders("{{a|x}} {{b}}", { b: "2" }, "html");
    expect(run()).toBe(run());
  });
});
