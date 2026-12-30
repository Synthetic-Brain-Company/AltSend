import type { ServiceError } from "./send-transactional.js";

// The details of a contact (D-124): a first name, a last name, and fields that the customer names.
// They are personal data. Nothing here puts a value in an error message, and no caller logs one.
//
// A detail is set by a value, and removed by `null`. A field that is left out is not changed.

export const MAX_NAME_LENGTH = 100;
export const MAX_ATTRIBUTES = 20;
export const MAX_ATTRIBUTE_KEY_LENGTH = 40;
export const MAX_ATTRIBUTE_VALUE_LENGTH = 500;

// A key is lower case letters, digits and "_", and starts with a letter: `plan`, `company_size`.
export const ATTRIBUTE_KEY = /^[a-z][a-z0-9_]*$/;
// A control character, or a character that changes the text direction. A value is one plain line.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
const REFUSED = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export type ContactDetailsInput = {
  firstName?: string | null | undefined;
  lastName?: string | null | undefined;
  // A key with a value sets it. A key with `null` removes it. A key that is left out stays.
  attributes?: Record<string, string | null> | undefined;
};

// The details after the checks. `undefined` means: leave as it is. `null` means: remove.
export type CheckedDetails = {
  firstName: string | null | undefined;
  lastName: string | null | undefined;
  attributes: Record<string, string | null> | undefined;
};

export type DetailsCheck =
  { ok: true; details: CheckedDetails } | { ok: false; error: ServiceError };

const bad = (
  code: "invalid_name" | "invalid_attributes",
  message: string,
  field: string,
): DetailsCheck => ({ ok: false, error: { code, message, field } });

function checkName(
  value: string | null | undefined,
  field: "firstName" | "lastName",
): { ok: true; value: string | null | undefined } | { ok: false; error: DetailsCheck } {
  if (value === undefined || value === null) return { ok: true, value };
  const name = value.trim();
  if (name === "" || name.length > MAX_NAME_LENGTH) {
    return {
      ok: false,
      error: bad(
        "invalid_name",
        `The name must be 1 to ${MAX_NAME_LENGTH} characters. To remove it, send null.`,
        field,
      ),
    };
  }
  if (REFUSED.test(name)) {
    return {
      ok: false,
      error: bad(
        "invalid_name",
        "The name cannot have line breaks, control characters or characters that change the text direction. Remove them and try again.",
        field,
      ),
    };
  }
  return { ok: true, value: name };
}

// Checks the details of one contact. Nothing is saved here, and a bad detail changes nothing.
export function checkContactDetails(input: ContactDetailsInput): DetailsCheck {
  const first = checkName(input.firstName, "firstName");
  if (!first.ok) return first.error;
  const last = checkName(input.lastName, "lastName");
  if (!last.ok) return last.error;

  let attributes: Record<string, string | null> | undefined;
  if (input.attributes !== undefined) {
    const entries = Object.entries(input.attributes);
    if (entries.length > MAX_ATTRIBUTES) {
      return bad(
        "invalid_attributes",
        `A contact can have at most ${MAX_ATTRIBUTES} fields. Send fewer.`,
        "attributes",
      );
    }
    attributes = {};
    for (const [key, value] of entries) {
      if (key.length > MAX_ATTRIBUTE_KEY_LENGTH || !ATTRIBUTE_KEY.test(key)) {
        return bad(
          "invalid_attributes",
          `A field name must be 1 to ${MAX_ATTRIBUTE_KEY_LENGTH} characters: lower case letters, digits and "_", starting with a letter.`,
          "attributes",
        );
      }
      // The key passed its check, so it is safe to name in the field.
      const field = `attributes.${key}`;
      if (value === null) {
        attributes[key] = null;
        continue;
      }
      const text = value.trim();
      if (text === "" || text.length > MAX_ATTRIBUTE_VALUE_LENGTH || REFUSED.test(text)) {
        return bad(
          "invalid_attributes",
          `A field value must be 1 to ${MAX_ATTRIBUTE_VALUE_LENGTH} characters of plain text, with no line breaks or control characters. To remove a field, send null.`,
          field,
        );
      }
      attributes[key] = text;
    }
  }
  return {
    ok: true,
    details: { firstName: first.value, lastName: last.value, attributes },
  };
}

// What to write for a contact that exists: the new first name, the new last name, and the new
// fields, as one object. Only what changed is in it. `null` keys are removed from the fields.
export function mergeAttributes(
  current: Record<string, string>,
  changes: Record<string, string | null> | undefined,
): { next: Record<string, string>; error: ServiceError | null } {
  const next = { ...current };
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  if (Object.keys(next).length > MAX_ATTRIBUTES) {
    return {
      next: current,
      error: {
        code: "invalid_attributes",
        message: `A contact can have at most ${MAX_ATTRIBUTES} fields. Remove one first.`,
        field: "attributes",
      },
    };
  }
  return { next, error: null };
}

// The columns of a contact that is made now. A `null` has nothing to remove, so it is dropped.
export function newContactColumns(details: CheckedDetails): {
  firstName: string | null;
  lastName: string | null;
  attributes: Record<string, string>;
} {
  return {
    firstName: details.firstName ?? null,
    lastName: details.lastName ?? null,
    attributes: Object.fromEntries(
      Object.entries(details.attributes ?? {}).filter(
        (entry): entry is [string, string] => entry[1] !== null,
      ),
    ),
  };
}
