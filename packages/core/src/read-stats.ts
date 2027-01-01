import {
  and,
  count,
  type Db,
  emailEvents,
  eq,
  gte,
  inArray,
  lt,
  messages,
  type SQL,
  sql,
} from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import {
  countEngagementByDay,
  countEngagementByStream,
  countEngagementInWindow,
  type Engagement,
  type EngagementWindow,
  noEngagement,
} from "./record-engagement.js";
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
export type StatsCounts = {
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

export const STATS_STREAMS = ["transactional", "marketing"] as const;
export type StatsStream = (typeof STATS_STREAMS)[number];

export type StatsView = StatsCounts & {
  since: Date;
  until: Date;
  // With `include: "engagement"` (D-145): what people did with the emails, as in the results of a
  // broadcast (D-142). It counts emails, not events, by the time of the open or the click. The
  // same field is on each day and each stream. Without it, the answer is the same as before.
  engagement?: Engagement;
  // With `interval: "day"` (D-121): one entry for each UTC day that the time touches, oldest first,
  // with 0 for a day with no mail. The counts of a day are the counts of the part of the time that
  // falls on that day, so all the days add up to the numbers above. `day` is "2026-12-10".
  days?: ({ day: string; engagement?: Engagement } & StatsCounts)[];
  // With `groupBy: "stream"` (D-121): the same counts for each stream. Both streams are always
  // there. The two add up to the numbers above.
  byStream?: Record<StatsStream, StatsCounts & { engagement?: Engagement }>;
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
  // Also count each UTC day on its own (D-121). The only value is `day`.
  interval?: "day";
  // Also count each stream on its own (D-121). The only value is `stream`.
  groupBy?: "stream";
  // Also count opens and clicks (D-145). The only value is `engagement`. Left out by default, so an
  // answer that was asked for before does not change.
  include?: "engagement";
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

  const emailWhere = and(
    gte(messages.createdAt, input.since),
    lt(messages.createdAt, input.until),
    ...messageFilters(caller, input),
  );
  // An event has no domain, stream or contact of its own: it counts if its email was sent from
  // the domain, in the stream and to the contact that were asked for. The emails are looked up in
  // the caller's account only. The event query is already in the account, so this check cannot
  // change an answer. It is a second lock.
  const eventWhere = and(
    eq(emailEvents.accountId, caller.accountId),
    // News from SES only. An open or a click is not counted here (D-136).
    inArray(emailEvents.type, EVENT_TYPES),
    gte(emailEvents.occurredAt, input.since),
    lt(emailEvents.occurredAt, input.until),
    hasFilter(input)
      ? inArray(
          emailEvents.messageId,
          db
            .select({ id: messages.id })
            .from(messages)
            .where(and(...messageFilters(caller, input))),
        )
      : undefined,
  );

  const [emailRows, eventRows] = await Promise.all([
    db
      .select({ status: messages.status, total: count() })
      .from(messages)
      .where(emailWhere)
      .groupBy(messages.status),
    db
      .select({ type: emailEvents.type, total: count() })
      .from(emailEvents)
      .where(eventWhere)
      .groupBy(emailEvents.type),
  ]);

  const whole = countsOf(emailRows, eventRows);
  let days: StatsView["days"] | null =
    input.interval === "day" ? await dayCounts(db, input, emailWhere, eventWhere) : null;
  let byStream: StatsView["byStream"] | null =
    input.groupBy === "stream" ? await streamCounts(db, caller, input, emailWhere) : null;
  let engagement: Engagement | null = null;
  if (input.include === "engagement") {
    // The same filters as the rest of the answer, and the same account.
    const window: EngagementWindow = {
      accountId: caller.accountId,
      since: input.since,
      until: input.until,
      ...(input.domainId === undefined ? {} : { domainId: input.domainId }),
      ...(input.stream === undefined ? {} : { stream: input.stream }),
      ...(input.contactId === undefined ? {} : { contactId: input.contactId }),
      ...(input.broadcastId === undefined ? {} : { broadcastId: input.broadcastId }),
    };
    engagement = await countEngagementInWindow(db, window);
    if (days !== null) {
      const perDay = await countEngagementByDay(db, window);
      days = days.map((entry) => ({
        ...entry,
        engagement: perDay.get(entry.day) ?? noEngagement(),
      }));
    }
    if (byStream !== null) {
      const perStream = await countEngagementByStream(db, window);
      byStream = {
        transactional: { ...byStream.transactional, engagement: perStream.transactional },
        marketing: { ...byStream.marketing, engagement: perStream.marketing },
      };
    }
  }
  return {
    ok: true,
    stats: {
      since: input.since,
      until: input.until,
      ...whole,
      ...(engagement === null ? {} : { engagement }),
      ...(days === null ? {} : { days }),
      ...(byStream === null ? {} : { byStream }),
    },
  };
}

type EmailRow = { status: MessageStatus; total: number };
// The queries already leave out an open or a click (D-136). `countsOf` checks again, so a new type of event never gets a count by chance.
type EventRow = { type: string; total: number };
const isNews = (type: string): type is EventType =>
  (EVENT_TYPES as readonly string[]).includes(type);

// The conditions on an email: it is in the caller's account, and it matches the filters on its
// domain, stream, contact and broadcast. The account is always first, so no query that uses this
// can count the email of another account.
function messageFilters(caller: KeyCaller, input: GetStatsInput): SQL[] {
  const filters: SQL[] = [eq(messages.accountId, caller.accountId)];
  if (input.domainId !== undefined) filters.push(eq(messages.domainId, input.domainId));
  if (input.stream !== undefined) filters.push(eq(messages.stream, input.stream));
  if (input.contactId !== undefined) filters.push(eq(messages.contactId, input.contactId));
  if (input.broadcastId !== undefined) filters.push(eq(messages.broadcastId, input.broadcastId));
  return filters;
}

const hasFilter = (input: GetStatsInput): boolean =>
  input.domainId !== undefined ||
  input.stream !== undefined ||
  input.contactId !== undefined ||
  input.broadcastId !== undefined;

// Every status and every type is there, with 0 when there is none.
function countsOf(emailRows: EmailRow[], eventRows: EventRow[]): StatsCounts {
  const byStatus = zeroed(MESSAGE_STATUSES);
  for (const row of emailRows) byStatus[row.status] = row.total;
  const byType = zeroed(EVENT_TYPES);
  for (const row of eventRows) if (isNews(row.type)) byType[row.type] = row.total;
  return {
    emails: { total: sum(byStatus), byStatus },
    events: { total: sum(byType), byType },
  };
}

// The UTC day of a time, as "2026-12-10". The same expression is used to group and to name the
// days, so a day that has mail is always in the list.
const dayOf = (column: typeof messages.createdAt | typeof emailEvents.occurredAt) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD')`;

// The days that the time touches: from the day of `since` to the day of the last moment before
// `until`. A time of at most 92 days touches at most 93 days.
function daysBetween(since: Date, until: Date): string[] {
  const days: string[] = [];
  const first = Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate());
  for (let at = first; at < until.getTime(); at += DAY_MS) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

async function dayCounts(
  db: Db,
  input: GetStatsInput,
  emailWhere: SQL | undefined,
  eventWhere: SQL | undefined,
): Promise<({ day: string } & StatsCounts)[]> {
  const [emailRows, eventRows] = await Promise.all([
    db
      .select({ day: dayOf(messages.createdAt), status: messages.status, total: count() })
      .from(messages)
      .where(emailWhere)
      .groupBy(dayOf(messages.createdAt), messages.status),
    db
      .select({ day: dayOf(emailEvents.occurredAt), type: emailEvents.type, total: count() })
      .from(emailEvents)
      .where(eventWhere)
      .groupBy(dayOf(emailEvents.occurredAt), emailEvents.type),
  ]);
  return daysBetween(input.since, input.until).map((day) => ({
    day,
    ...countsOf(
      emailRows.filter((row) => row.day === day),
      eventRows.filter((row) => row.day === day),
    ),
  }));
}

async function streamCounts(
  db: Db,
  caller: KeyCaller,
  input: GetStatsInput,
  emailWhere: SQL | undefined,
): Promise<Record<StatsStream, StatsCounts>> {
  const [emailRows, eventRows] = await Promise.all([
    db
      .select({ stream: messages.stream, status: messages.status, total: count() })
      .from(messages)
      .where(emailWhere)
      .groupBy(messages.stream, messages.status),
    // The stream of an event is the stream of its email. The email must be in the caller's
    // account, so an event can never be counted against another account's email.
    db
      .select({ stream: messages.stream, type: emailEvents.type, total: count() })
      .from(emailEvents)
      .innerJoin(messages, eq(messages.id, emailEvents.messageId))
      .where(
        and(
          eq(emailEvents.accountId, caller.accountId),
          inArray(emailEvents.type, EVENT_TYPES),
          gte(emailEvents.occurredAt, input.since),
          lt(emailEvents.occurredAt, input.until),
          ...messageFilters(caller, input),
        ),
      )
      .groupBy(messages.stream, emailEvents.type),
  ]);
  const one = (stream: StatsStream) =>
    countsOf(
      emailRows.filter((row) => row.stream === stream),
      eventRows.filter((row) => row.stream === stream),
    );
  return { transactional: one("transactional"), marketing: one("marketing") };
}

function sum(values: Record<string, number>): number {
  return Object.values(values).reduce((all, one) => all + one, 0);
}
