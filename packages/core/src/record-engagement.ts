import {
  and,
  countDistinct,
  type Db,
  emailEvents,
  eq,
  gte,
  inArray,
  lt,
  messages,
  sql,
} from "@altsend/db";
import { isLikelyMachine, type MachineActivityConfig } from "@altsend/safeguards";
import type { ServiceError } from "./send-transactional.js";

// Saves one open or one click on a marketing email (D-136). The route that receives the link has
// already checked the signature, so the message ID is ours.
//
// An open or a click changes nothing about the email, the contact or the account. It adds one event
// and nothing else: it never suppresses, bills, pauses or sends. A fake open (Apple Mail Privacy
// Protection, a link scanner) says nothing about a person, so an event that looks like a program is
// marked `likelyMachine` and is still saved (CLAUDE.md, "Gotchas"). Nothing may act on any open or
// click, real or not. A scan test checks that.
//
// The log is not written. An open is not a change made by a person, an agent or a key, and one
// email can be opened many times.
export type RecordEngagementInput = {
  messageId: string;
  type: "opened" | "clicked";
  // When we saw it.
  at: Date;
  userAgent: string | null;
  network: string | null;
  // For a click: tells one address in the email from another. Empty for an open.
  linkKey?: string | undefined;
  machine: MachineActivityConfig;
};

export type RecordEngagementResult =
  { ok: true; recorded: boolean; likelyMachine: boolean } | { ok: false; error: ServiceError };

const HOUR_MS = 60 * 60 * 1000;

// This is the one read of a message that is not scoped by account, like `recordEmailEventByMessageId`.
// It is safe because the ID is unique across all accounts and signed, and the account that it finds
// is used only to save the event in that account.
//
// The same person opening the same email many times in one hour is one event, so a page that is
// reloaded, or a program that fetches again, cannot fill the table. A person and a program in the
// same hour are two events.
export async function recordEngagement(
  db: Db,
  input: RecordEngagementInput,
): Promise<RecordEngagementResult> {
  const [message] = await db
    .select({ accountId: messages.accountId, stream: messages.stream, sentAt: messages.sentAt })
    .from(messages)
    .where(eq(messages.id, input.messageId));
  // Only a marketing email carries tracking. Anything else is not one of ours to track.
  if (message?.stream !== "marketing") {
    return {
      ok: false,
      error: {
        code: "message_not_found",
        message: "We have no message with this ID.",
        field: "messageId",
      },
    };
  }
  const secondsSinceSent =
    message.sentAt === null ? null : (input.at.getTime() - message.sentAt.getTime()) / 1000;
  const likelyMachine = isLikelyMachine(
    { userAgent: input.userAgent, network: input.network, secondsSinceSent },
    input.machine,
  );
  const hour = Math.floor(input.at.getTime() / HOUR_MS);
  const sourceEventId = [
    "engage",
    input.type,
    input.messageId,
    input.linkKey ?? "-",
    likelyMachine ? "machine" : "person",
    hour,
  ].join(":");
  const created = await db
    .insert(emailEvents)
    .values({
      accountId: message.accountId,
      messageId: input.messageId,
      type: input.type,
      sourceEventId,
      occurredAt: input.at,
      likelyMachine,
    })
    .onConflictDoNothing()
    .returning({ id: emailEvents.id });
  return { ok: true, recorded: created.length > 0, likelyMachine };
}

// What people did with some emails (D-142, D-145). Each number counts distinct emails, not events:
// an email that was opened five times counts once. An open or a click that looks like a program is
// counted apart and never in `opened` or `clicked`. An email that has both kinds counts in both.
// All four are 0 when tracking is off or nobody opened anything.
//
// It only reads. The account is in every part of the query, and the link between an event and its
// email goes through the account on both sides, as the table does. The log is not written.
export type Engagement = {
  opened: number;
  clicked: number;
  likelyMachineOpened: number;
  likelyMachineClicked: number;
};
export type BroadcastEngagement = Engagement;

// Four zeros: no open and no click.
export const noEngagement = (): Engagement => ({
  opened: 0,
  clicked: 0,
  likelyMachineOpened: 0,
  likelyMachineClicked: 0,
});

type EngagementRow = { type: string; machine: boolean; emails: number };

function foldEngagement(rows: readonly EngagementRow[]): Engagement {
  const engagement = noEngagement();
  for (const row of rows) {
    if (row.type === "opened") {
      engagement[row.machine ? "likelyMachineOpened" : "opened"] = row.emails;
    } else if (row.type === "clicked") {
      engagement[row.machine ? "likelyMachineClicked" : "clicked"] = row.emails;
    }
  }
  return engagement;
}

export async function countBroadcastEngagement(
  db: Db,
  input: { accountId: string; broadcastId: string },
): Promise<Engagement> {
  const rows = await db
    .select({
      type: emailEvents.type,
      machine: emailEvents.likelyMachine,
      emails: countDistinct(emailEvents.messageId),
    })
    .from(emailEvents)
    .innerJoin(
      messages,
      and(eq(messages.accountId, emailEvents.accountId), eq(messages.id, emailEvents.messageId)),
    )
    .where(
      and(
        eq(emailEvents.accountId, input.accountId),
        eq(messages.broadcastId, input.broadcastId),
        inArray(emailEvents.type, ["opened", "clicked"]),
      ),
    )
    .groupBy(emailEvents.type, emailEvents.likelyMachine);
  return foldEngagement(rows);
}

// The same numbers for the stats of a time (D-145). `since` is included and `until` is not, by the
// time of the event, as for the other stats. The filters are the ones of the stats: they work on
// the email of the event, and each one is optional.
export type EngagementWindow = {
  accountId: string;
  since: Date;
  until: Date;
  domainId?: string;
  stream?: "transactional" | "marketing";
  contactId?: string;
  broadcastId?: string;
};

function windowWhere(input: EngagementWindow) {
  return and(
    eq(emailEvents.accountId, input.accountId),
    inArray(emailEvents.type, ["opened", "clicked"]),
    gte(emailEvents.occurredAt, input.since),
    lt(emailEvents.occurredAt, input.until),
    input.domainId === undefined ? undefined : eq(messages.domainId, input.domainId),
    input.stream === undefined ? undefined : eq(messages.stream, input.stream),
    input.contactId === undefined ? undefined : eq(messages.contactId, input.contactId),
    input.broadcastId === undefined ? undefined : eq(messages.broadcastId, input.broadcastId),
  );
}

const joined = and(
  eq(messages.accountId, emailEvents.accountId),
  eq(messages.id, emailEvents.messageId),
);

export async function countEngagementInWindow(
  db: Db,
  input: EngagementWindow,
): Promise<Engagement> {
  const rows = await db
    .select({
      type: emailEvents.type,
      machine: emailEvents.likelyMachine,
      emails: countDistinct(emailEvents.messageId),
    })
    .from(emailEvents)
    .innerJoin(messages, joined)
    .where(windowWhere(input))
    .groupBy(emailEvents.type, emailEvents.likelyMachine);
  return foldEngagement(rows);
}

// One entry for each UTC day that has an open or a click, as "2026-12-10". A day with none is not
// in the answer: the caller gives it zeros. An email that was opened on two days counts on both, so
// the days do not add up to the whole.
export async function countEngagementByDay(
  db: Db,
  input: EngagementWindow,
): Promise<Map<string, Engagement>> {
  const day = sql<string>`to_char(${emailEvents.occurredAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      day,
      type: emailEvents.type,
      machine: emailEvents.likelyMachine,
      emails: countDistinct(emailEvents.messageId),
    })
    .from(emailEvents)
    .innerJoin(messages, joined)
    .where(windowWhere(input))
    .groupBy(day, emailEvents.type, emailEvents.likelyMachine);
  const days = new Map<string, EngagementRow[]>();
  for (const row of rows) days.set(row.day, [...(days.get(row.day) ?? []), row]);
  return new Map([...days].map(([name, group]) => [name, foldEngagement(group)]));
}

// The stream of an event is the stream of its email. Both streams are always in the answer.
export async function countEngagementByStream(
  db: Db,
  input: EngagementWindow,
): Promise<Record<"transactional" | "marketing", Engagement>> {
  const rows = await db
    .select({
      stream: messages.stream,
      type: emailEvents.type,
      machine: emailEvents.likelyMachine,
      emails: countDistinct(emailEvents.messageId),
    })
    .from(emailEvents)
    .innerJoin(messages, joined)
    .where(windowWhere(input))
    .groupBy(messages.stream, emailEvents.type, emailEvents.likelyMachine);
  return {
    transactional: foldEngagement(rows.filter((row) => row.stream === "transactional")),
    marketing: foldEngagement(rows.filter((row) => row.stream === "marketing")),
  };
}
