import { and, count, countDistinct, type Db, eq, gte, lt, messages } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import type { ServiceError } from "./send-transactional.js";

// Usage for one calendar month (D-104). An active contact is an address that we emailed in the
// month (CLAUDE.md, "Architecture invariants"). The numbers come from the stored send records every
// time, never from a counter that could drift. This code only reads. Nothing in the send path
// reads it, so a limit can never hold, delay or block an email, and a transactional email is never
// held by it (CLAUDE.md, rule 3). `tests/safeguards/usage.test.ts` checks that.

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
// A month before the product existed, or far ahead, is a typing mistake.
const FIRST_YEAR = 2020;
const LAST_YEAR = 2200;

export type UsageView = {
  // The month that was asked for, as "2026-12".
  month: string;
  // The month in UTC. `since` is included and `until` is not.
  since: Date;
  until: Date;
  // Addresses that got at least one email that SES took in this month.
  activeContacts: {
    // Each address once, even if it got mail in both streams.
    total: number;
    byStream: { transactional: number; marketing: number };
  };
  emails: {
    // Emails that SES took in this month.
    total: number;
    byStream: { transactional: number; marketing: number };
  };
  // The limit of active contacts that was set, or null when none is set.
  limit: number | null;
  // The limit minus the active contacts, or null with no limit. It can be below 0.
  remaining: number | null;
  // True when the active contacts are above the limit. It is a number to show. It never stops mail.
  overLimit: boolean;
};

export type GetUsageInput = {
  // "2026-12". The month is in UTC.
  month: string;
  // From the settings of the Worker. Not from the account: plans are not built yet.
  limit: number | null;
};

export type GetUsageResult = { ok: true; usage: UsageView } | { ok: false; error: ServiceError };

// Turns "2026-12" into its first and its last moment, or says no. A month that does not exist,
// such as "2026-13", and a year that is out of range are refused.
export function monthRange(month: string): { since: Date; until: Date } | null {
  const match = MONTH.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  if (year < FIRST_YEAR || year > LAST_YEAR) return null;
  return {
    since: new Date(Date.UTC(year, index, 1)),
    until: new Date(Date.UTC(year, index + 1, 1)),
  };
}

// Counts the active contacts and the emails of the caller's account in a month (D-104). It needs
// `usage:read`. The account comes from the caller. Reading is not written to the activity log.
export async function getUsageAs(
  db: Db,
  caller: KeyCaller,
  input: GetUsageInput,
): Promise<GetUsageResult> {
  if (!caller.scopes.includes("usage:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read usage. Use a key with the usage:read scope.",
      },
    };
  }
  const range = monthRange(input.month);
  if (!range) {
    return {
      ok: false,
      error: {
        code: "invalid_month",
        message: `The month must look like 2026-12, from ${FIRST_YEAR}-01 to ${LAST_YEAR}-12. Fix it and try again.`,
        field: "month",
      },
    };
  }

  const inMonth = and(
    eq(messages.accountId, caller.accountId),
    gte(messages.sentAt, range.since),
    lt(messages.sentAt, range.until),
  );
  const [[all], perStream] = await Promise.all([
    db
      .select({ contacts: countDistinct(messages.contactId), emails: count() })
      .from(messages)
      .where(inMonth),
    db
      .select({
        stream: messages.stream,
        contacts: countDistinct(messages.contactId),
        emails: count(),
      })
      .from(messages)
      .where(inMonth)
      .groupBy(messages.stream),
  ]);

  const stream = (name: "transactional" | "marketing") => {
    const row = perStream.find((r) => r.stream === name);
    return { contacts: row?.contacts ?? 0, emails: row?.emails ?? 0 };
  };
  const transactional = stream("transactional");
  const marketing = stream("marketing");
  const active = all?.contacts ?? 0;
  const { limit } = input;
  return {
    ok: true,
    usage: {
      month: input.month,
      since: range.since,
      until: range.until,
      activeContacts: {
        total: active,
        byStream: { transactional: transactional.contacts, marketing: marketing.contacts },
      },
      emails: {
        total: all?.emails ?? 0,
        byStream: { transactional: transactional.emails, marketing: marketing.emails },
      },
      limit,
      remaining: limit === null ? null : limit - active,
      overLimit: limit !== null && active > limit,
    },
  };
}
