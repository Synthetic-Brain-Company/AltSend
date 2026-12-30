import { fillPlaceholders } from "@altsend/email";

// The words of one marketing email for one contact (D-125). The words of a broadcast hold
// placeholders. They are filled here, once for each email, from the details of the contact it goes
// to. Nothing is saved: the broadcast keeps its placeholders, and each email is built again from
// them, so a retry builds the same email. It reads no other contact, so one person's details never
// reach another person's email.

export type ContactForWords = {
  email: string;
  firstName: string | null;
  lastName: string | null;
  attributes: Record<string, string>;
};

export type Words = { subject: string; bodyText: string; bodyHtml: string | null };

// The names that a placeholder can use for a contact: `firstName`, `lastName`, `email` and the
// custom fields. The three built-in names win over a custom field with the same name.
export function contactValues(contact: ContactForWords): Record<string, string> {
  const values: Record<string, string> = { ...contact.attributes };
  values.email = contact.email;
  if (contact.firstName !== null) values.firstName = contact.firstName;
  if (contact.lastName !== null) values.lastName = contact.lastName;
  return values;
}

// The subject as one line, the text as it is, the HTML with every value escaped.
export function fillWords(words: Words, values: Readonly<Record<string, string>>): Words {
  return {
    subject: fillPlaceholders(words.subject, values, "line"),
    bodyText: fillPlaceholders(words.bodyText, values, "text"),
    bodyHtml: words.bodyHtml === null ? null : fillPlaceholders(words.bodyHtml, values, "html"),
  };
}
