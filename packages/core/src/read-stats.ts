import { and, count, type Db, emailEvents, eq, gte, inArray, lt, messages } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import type { ServiceError } from "./send-transactional.js";

// The longest time that one stats question may cover, in days (D-062). A question about a longer
// time is refused with `invalid_window`, so one call cannot count a whole year of mail.
export const MAX_STATS_WINDOW_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

const MESSAGE_STATUSES = [
  "queued",
  "sent",
  "delivered",
  "bounced",
  "complained",
  "failed",
] as const;
const EVENT_TYPES = [
  "delivered",
  "hard_bounce",
  "soft_bounce",
  "complaint",
  "reject",
  "delivery_delay",
] as const;

export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export type EventType = (typeof EVENT_TYPES)[number];

// What a customer may see as numbers for a time (D-062). Every status and every type is always
// there, with 0 when there is none, so a program never has to guess if a name is missing.
export type StatsView = {
  since: Date;
  until: Date;
  emails: {
    // Emails that we accepted in this time, and where each one stands now.
    total: number;
    byStatus: Record<MessageStatus, number>;
  };
  events: {
    // What SES told us in this time, by when it happened.
    total: number;
    byType: Record<EventType, number>;
  };
};

export type GetStatsInput = {
  // Included.
  since: Date;
  // Not included.
  until: Date;
  // Only the emails sent from this domain, and their events (D-087). A domain of another account
  // matches nothing, so every number is 0.
  domainId?: string;
  // Only the emails of this stream, and their events (D-090). It works with `domainId`.
  stream?: "transactional" | "marketing";
  // Only the emails sent to this contact, and their events (D-091). A contact of another account
  // matches nothing, so every number is 0. It works with `domainId` and `stream`.
  contactId?: string;
  // Only the emails of this broadcast, and their events (D-110). A broadcast of another account
  // matches nothing, so every number is 0. It works with the other filters.
  broadcastId?: string;
};

export type GetStatsResult = { ok: true; stats: StatsView } | { ok: false; error: ServiceError };

function zeroed<K extends string>(names: readonly K[]): Record<K, number> {
  return Object.fromEntries(names.map((name) => [name, 0])) as Record<K, number>;
}

// Counts the emails and the SES events of the caller's account in a time (D-062). It checks the
// `emails:read` scope, and the account comes from the caller. The time must be real, must not be
// empty, and must not be longer than MAX_STATS_WINDOW_DAYS. The counts come from the stored rows
// every time, not from a counter that could drift. Reading is not written to the activity log.
export async function getStatsAs(
  db: Db,
  caller: KeyCaller,
  input: GetStatsInput,
): Promise<GetStatsResult> {
  if (!caller.scopes.includes("emails:read")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      },
    };
  }
  const span = input.until.getTime() - input.since.getTime();
  if (Number.isNaN(span) || span <= 0) {
    return {
      ok: false,
      error: {
        code: "invalid_window",
        message: "The since time must be before the until time. Check both and try again.",
        field: "since",
      },
    };
  }
  if (span > MAX_STATS_WINDOW_DAYS * DAY_MS) {
    return {
      ok: false,
      error: {
        code: "invalid_window",
        message: `The time can be at most ${MAX_STATS_WINDOW_DAYS} days. Ask for a shorter time.`,
        field: "since",
      },
    };
  }

  const [emailRows, eventRows] = await Promise.all([
    db
      .select({ status: messages.status, total: count() })
      .from(messages)
      .where(
        and(
          eq(messages.accountId, caller.accountId),
          gte(messages.createdAt, input.since),
          lt(messages.createdAt, input.until),
          input.domainId === undefined ? undefined : eq(messages.domainId, input.domainId),
          input.stream === undefined ? undefined : eq(messages.stream, input.stream),
          input.contactId === undefined ? undefined : eq(messages.contactId, input.contactId),
          input.broadcastId === undefined ? undefined : eq(messages.broadcastId, input.broadcastId),
        ),
      )
      .groupBy(messages.status),
    db
      .select({ type: emailEvents.type, total: count() })
      .from(emailEvents)
      .where(
        and(
          eq(emailEvents.accountId, caller.accountId),
          gte(emailEvents.occurredAt, input.since),
          lt(emailEvents.occurredAt, input.until),
          // An event has no domain, stream or contact of its own: it counts if its email was sent
          // from the domain, in the stream and to the contact that were asked for. The emails are
          // looked up in the caller's account only. The event query is already in the account, so
          // this check cannot change an answer. It is a second lock.
          input.domainId === undefined &&
            input.stream === undefined &&
            input.contactId === undefined &&
            input.broadcastId === undefined
            ? undefined
            : inArray(
                emailEvents.messageId,
                db
                  .select({ id: messages.id })
                  .from(messages)
                  .where(
                    and(
                      eq(messages.accountId, caller.accountId),
                      input.domainId === undefined
                        ? undefined
                        : eq(messages.domainId, input.domainId),
                      input.stream === undefined ? undefined : eq(messages.stream, input.stream),
                      input.contactId === undefined
                        ? undefined
                        : eq(messages.contactId, input.contactId),
                      input.broadcastId === undefined
                        ? undefined
                        : eq(messages.broadcastId, input.broadcastId),
                    ),
                  ),
              ),
        ),
      )
      .groupBy(emailEvents.type),
  ]);

  const byStatus = zeroed(MESSAGE_STATUSES);
  for (const row of emailRows) byStatus[row.status] = row.total;
  const byType = zeroed(EVENT_TYPES);
  for (const row of eventRows) byType[row.type] = row.total;
  return {
    ok: true,
    stats: {
      since: input.since,
      until: input.until,
      emails: { total: sum(byStatus), byStatus },
      events: { total: sum(byType), byType },
    },
  };
}

function sum(values: Record<string, number>): number {
  return Object.values(values).reduce((all, one) => all + one, 0);
}
