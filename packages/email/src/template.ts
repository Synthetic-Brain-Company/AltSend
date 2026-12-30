// Placeholders in an email (D-125). A placeholder is written `{{name}}` or `{{name|fallback}}`.
// The name is the name of a value: `firstName`, `lastName`, `email`, or a custom field of the
// contact. The fallback is the words to use when there is no value. This file only reads and
// fills the text. It has no I/O, no time and no random, so the same input gives the same output,
// and a retry builds the same email.

export const MAX_PLACEHOLDER_NAME_LENGTH = 40;
export const MAX_FALLBACK_LENGTH = 100;

// A name starts with a letter and has letters, digits and "_": `firstName`, `plan`, `company_size`.
const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
// A whole placeholder. `{{` and `}}` with no brace inside.
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
// A control character, or a character that changes the text direction. One line of plain text.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
const REFUSED = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const REFUSED_ALL = new RegExp(REFUSED.source, "g");

export type Placeholder = { name: string; fallback: string | null };

export type PlaceholderProblem =
  // A `{{` that does not start a whole placeholder.
  | "not_closed"
  // The name is empty, too long or has characters that are not allowed.
  | "bad_name"
  // The fallback is too long, or has a `|` or a control character.
  | "bad_fallback";

export type ReadPlaceholders =
  { ok: true; placeholders: Placeholder[] } | { ok: false; problem: PlaceholderProblem };

function readOne(
  inside: string,
): { ok: true; placeholder: Placeholder } | { ok: false; problem: PlaceholderProblem } {
  const bar = inside.indexOf("|");
  const name = (bar === -1 ? inside : inside.slice(0, bar)).trim();
  if (name.length === 0 || name.length > MAX_PLACEHOLDER_NAME_LENGTH || !NAME.test(name)) {
    return { ok: false, problem: "bad_name" };
  }
  if (bar === -1) return { ok: true, placeholder: { name, fallback: null } };
  const fallback = inside.slice(bar + 1).trim();
  if (fallback.length > MAX_FALLBACK_LENGTH || fallback.includes("|") || REFUSED.test(fallback)) {
    return { ok: false, problem: "bad_fallback" };
  }
  return { ok: true, placeholder: { name, fallback } };
}

// Reads every placeholder of a text, in order. A text with no placeholder is fine. A `{{` that is
// not part of a whole, valid placeholder is a problem, so a typo is never sent as it is.
export function readPlaceholders(text: string): ReadPlaceholders {
  const placeholders: Placeholder[] = [];
  for (const match of text.matchAll(PLACEHOLDER)) {
    const one = readOne(match[1] ?? "");
    if (!one.ok) return one;
    placeholders.push(one.placeholder);
  }
  if (text.replace(PLACEHOLDER, "").includes("{{")) return { ok: false, problem: "not_closed" };
  return { ok: true, placeholders };
}

// How a value is written into the text. `text`: as it is. `html`: with the characters that HTML
// reads as markup turned into entities. `line`: for a subject, with every control character and
// text direction character turned into a space, so a value can never end the header line.
export type FillMode = "text" | "html" | "line";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function shape(value: string, mode: FillMode): string {
  if (mode === "html") return escapeHtml(value);
  if (mode === "line") return value.replace(REFUSED_ALL, " ");
  return value;
}

// Fills the placeholders of a text. A name that has a value (not empty) gets the value. Any other
// name gets its fallback, or nothing when it has none. A text that is not valid is given back as
// it is. Only the own values of `values` count, so a name such as `constructor` is not a value.
export function fillPlaceholders(
  text: string,
  values: Readonly<Record<string, string>>,
  mode: FillMode,
): string {
  if (!readPlaceholders(text).ok) return text;
  return text.replace(PLACEHOLDER, (_whole, inside: string) => {
    const one = readOne(inside);
    if (!one.ok) return "";
    const { name, fallback } = one.placeholder;
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    return shape(value !== undefined && value !== "" ? value : (fallback ?? ""), mode);
  });
}
