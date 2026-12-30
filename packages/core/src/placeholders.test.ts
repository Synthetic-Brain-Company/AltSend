import { describe, expect, it } from "vitest";
import { contactValues, fillWords } from "./personalize.js";
import { placeholderMessage } from "./placeholders.js";

describe("placeholderMessage", () => {
  it("is fine with no placeholder, and with good ones", () => {
    expect(placeholderMessage("Hello", "text", true)).toBeNull();
    expect(placeholderMessage("Hi {{firstName|friend}} {{email}}", "subject", true)).toBeNull();
    expect(placeholderMessage("Hi {{firstName}}", "text", false)).toBeNull();
  });

  it("names the place and the placeholder that has no fallback, when a fallback is needed", () => {
    expect(placeholderMessage("Hi {{firstName}}", "HTML", true)).toBe(
      "The placeholder {{firstName}} in the HTML has no fallback. Write it like {{firstName|there}}, so a contact with no value still gets a good email.",
    );
  });

  it("does not need a fallback for {{email}}", () => {
    expect(placeholderMessage("{{email}}", "text", true)).toBeNull();
  });

  it("says what is wrong with a bad placeholder, in plain words, without echoing the text", () => {
    const open = placeholderMessage("secret {{oops", "text", false) ?? "";
    expect(open).toContain("does not close");
    expect(open).not.toContain("secret");
    expect(placeholderMessage("{{1x}}", "subject", false)).toContain("name that is not valid");
    expect(placeholderMessage("{{a|b|c}}", "text", false)).toContain("fallback");
  });
});

describe("contactValues and fillWords", () => {
  const contact = {
    email: "ann@example.org",
    firstName: "Ann",
    lastName: null,
    attributes: { city: "Oslo", email: "other@example.net" },
  };

  it("gives the details of the contact, and a built-in name wins over a custom field", () => {
    expect(contactValues(contact)).toEqual({
      city: "Oslo",
      email: "ann@example.org",
      firstName: "Ann",
    });
  });

  it("fills the subject, the text and the HTML, and leaves a missing HTML missing", () => {
    const values = contactValues(contact);
    expect(
      fillWords(
        {
          subject: "Hi {{firstName|friend}}",
          bodyText: "{{lastName|Sir}} from {{city|town}}",
          bodyHtml: "<p>{{city}}</p>",
        },
        values,
      ),
    ).toEqual({ subject: "Hi Ann", bodyText: "Sir from Oslo", bodyHtml: "<p>Oslo</p>" });
    expect(fillWords({ subject: "x", bodyText: "y", bodyHtml: null }, values).bodyHtml).toBeNull();
  });
});
