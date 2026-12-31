import { contacts, messages, sql } from "@altsend/db";

// The marketing ceiling (D-131): the most marketing emails that one person gets in a calendar
// month (UTC). It is a safeguard for the people who get the mail, and it holds only marketing. A
// transactional email never counts toward it and is never held by it (CLAUDE.md, rule 3).
//
// The number comes from the setting MARKETING_CEILING_PER_MONTH, so it is not in the code. When
// the setting is not set, there is no ceiling. Both Workers that start a broadcast (the API and
// the timed job) read the setting with `readMarketingCeiling`, so a value means the same thing
// in both.

const WHOLE_NUMBER = /^\d+$/;

// Reads the setting. Not set, or empty, means no ceiling (`null`). A value that is not a whole
// number above 0 throws: a ceiling of 0 would stop all marketing mail without anyone saying so, so
// it is refused. An error names the setting and never shows the value.
export function readMarketingCeiling(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const number = Number(value);
  if (!WHOLE_NUMBER.test(value) || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error(
      "The setting MARKETING_CEILING_PER_MONTH must be a whole number of emails above 0, such as 30. Fix it, or remove it to have no ceiling.",
    );
  }
  return number;
}

// The first moment of the calendar month (UTC) that `now` is in.
export function ceilingMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

// True for a contact that already got `ceiling` marketing emails or more since `since`. It counts
// the emails that were saved for the person: queued, sent, delivered, bounced and complained. An
// email that failed before it left is not counted, because the person never got it. A
// transactional email is not counted. The count comes from the send records, never from a counter
// (CLAUDE.md, "Active contacts").
export function reachedCeiling(ceiling: number, since: Date) {
  return sql`(
    select count(*) from ${messages}
    where ${messages.accountId} = ${contacts.accountId}
      and ${messages.contactId} = ${contacts.id}
      and ${messages.stream} = 'marketing'
      and ${messages.status} <> 'failed'
      and ${messages.createdAt} >= ${since.toISOString()}::timestamptz
  ) >= ${ceiling}`;
}
