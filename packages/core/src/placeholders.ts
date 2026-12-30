import { readPlaceholders } from "@altsend/email";

// The checks on the placeholders of a text (D-125), the same for a template and for a broadcast
// draft. A placeholder is `{{name}}` or `{{name|fallback}}`. The checks give back a sentence for
// the customer, or null when the text is fine. The sentences name the placeholder and never a
// value.

export type PlaceholderPlace = "subject" | "text" | "HTML";

// A broadcast goes to many people, and some of them have no value for a name. So a broadcast needs
// a fallback for every placeholder, except for `email`: every contact has an address.
export const ALWAYS_THERE = "email";

export function placeholderMessage(
  text: string,
  place: PlaceholderPlace,
  needFallback: boolean,
): string | null {
  const read = readPlaceholders(text);
  if (!read.ok) {
    if (read.problem === "not_closed") {
      return `The ${place} has a "{{" that does not close, or that is not a placeholder. Write a placeholder like {{firstName}} or {{firstName|there}}.`;
    }
    if (read.problem === "bad_name") {
      return `A placeholder in the ${place} has a name that is not valid. A name has letters, digits and "_", starts with a letter, and has up to 40 characters.`;
    }
    return `A fallback in the ${place} is not valid. A fallback has up to 100 characters of plain text, with no "|" and no line breaks.`;
  }
  if (needFallback) {
    const bare = read.placeholders.find(
      (one) => one.fallback === null && one.name !== ALWAYS_THERE,
    );
    if (bare) {
      return `The placeholder {{${bare.name}}} in the ${place} has no fallback. Write it like {{${bare.name}|there}}, so a contact with no value still gets a good email.`;
    }
  }
  return null;
}
