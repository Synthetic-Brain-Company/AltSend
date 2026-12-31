import { and, type Db, emailEvents, eq, messages, sql } from "@altsend/db";

// The soft-bounce rule (D-135). A soft bounce is a delivery that failed for now: a full mailbox, a
// server that is down. One is normal. A run of them with no delivery in between means the address
// is not working, and mailing it again hurts our name with the mailbox providers. So after enough
// soft bounces in a row, the address is blocked for marketing mail.
//
// It blocks marketing only. A transactional email is never held by it (CLAUDE.md, rule 3), so a
// full mailbox cannot stop a password reset for good. A hard bounce still blocks all mail at once
// (D-016), and that is not changed here.
//
// The numbers come from two settings, so they are not in the code. When neither is set, the rule
// is off.

export type SoftBounceRule = {
  // How many soft bounces, with no delivery between them, block the address.
  limit: number;
  // How far back a soft bounce still counts, in milliseconds.
  windowMs: number;
};

const WHOLE_NUMBER = /^\d{1,9}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
// A limit of 1 would be a hard bounce under another name, so the least is 2.
export const MIN_SOFT_BOUNCE_LIMIT = 2;
export const MAX_SOFT_BOUNCE_LIMIT = 100;
export const MAX_SOFT_BOUNCE_WINDOW_DAYS = 365;

// Reads the two settings. Both missing or empty means the rule is off (`null`). Only one of them
// set, or a value that is not a whole number in range, throws: a half-set rule would be off in
// silence. An error names the setting and never shows the value.
export function readSoftBounceRule(
  limit: string | undefined,
  windowDays: string | undefined,
): SoftBounceRule | null {
  const limitSet = limit !== undefined && limit !== "";
  const windowSet = windowDays !== undefined && windowDays !== "";
  if (!limitSet && !windowSet) return null;
  if (!limitSet) {
    throw new Error(
      "The setting SOFT_BOUNCE_LIMIT is not set, but SOFT_BOUNCE_WINDOW_DAYS is. Set both, or remove both to turn the rule off.",
    );
  }
  if (!windowSet) {
    throw new Error(
      "The setting SOFT_BOUNCE_WINDOW_DAYS is not set, but SOFT_BOUNCE_LIMIT is. Set both, or remove both to turn the rule off.",
    );
  }
  const limitNumber = Number(limit);
  if (
    !WHOLE_NUMBER.test(limit) ||
    limitNumber < MIN_SOFT_BOUNCE_LIMIT ||
    limitNumber > MAX_SOFT_BOUNCE_LIMIT
  ) {
    throw new Error(
      `The setting SOFT_BOUNCE_LIMIT must be a whole number from ${MIN_SOFT_BOUNCE_LIMIT} to ${MAX_SOFT_BOUNCE_LIMIT}, such as 3. Fix it, or remove both settings to turn the rule off.`,
    );
  }
  const days = Number(windowDays);
  if (!WHOLE_NUMBER.test(windowDays) || days < 1 || days > MAX_SOFT_BOUNCE_WINDOW_DAYS) {
    throw new Error(
      `The setting SOFT_BOUNCE_WINDOW_DAYS must be a whole number of days from 1 to ${MAX_SOFT_BOUNCE_WINDOW_DAYS}, such as 7. Fix it, or remove both settings to turn the rule off.`,
    );
  }
  return { limit: limitNumber, windowMs: days * DAY_MS };
}

// True when the contact has soft-bounced `rule.limit` times or more, on that many different
// emails, in the window that ends at `at`, with no delivery after the first of them. A delivery to
// the contact, on any email, ends the run. The count comes from the stored events, never from a
// counter, so a repeat of the same news cannot count twice (CLAUDE.md, "Active contacts").
export async function reachedSoftBounceLimit(
  db: Pick<Db, "select">,
  input: { accountId: string; contactId: string; at: Date; rule: SoftBounceRule },
): Promise<boolean> {
  const { accountId, contactId, at, rule } = input;
  const since = new Date(at.getTime() - rule.windowMs);
  const [row] = await db
    .select({ count: sql<number>`count(distinct ${emailEvents.messageId})::int` })
    .from(emailEvents)
    .innerJoin(
      messages,
      and(eq(messages.accountId, emailEvents.accountId), eq(messages.id, emailEvents.messageId)),
    )
    .where(
      and(
        eq(emailEvents.accountId, accountId),
        eq(messages.contactId, contactId),
        eq(emailEvents.type, "soft_bounce"),
        sql`${emailEvents.occurredAt} >= ${since.toISOString()}::timestamptz`,
        sql`${emailEvents.occurredAt} <= ${at.toISOString()}::timestamptz`,
        sql`${emailEvents.occurredAt} > coalesce((
          select max(delivered.occurred_at)
          from email_events delivered
          join messages delivered_message
            on delivered_message.account_id = delivered.account_id
           and delivered_message.id = delivered.message_id
          where delivered.account_id = ${accountId}
            and delivered_message.contact_id = ${contactId}
            and delivered.type = 'delivered'
        ), '-infinity'::timestamptz)`,
      ),
    );
  return (row?.count ?? 0) >= rule.limit;
}
