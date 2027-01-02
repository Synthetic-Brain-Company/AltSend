import {
  type ActivityRead,
  API_KEY_SCOPES,
  type ApprovalRead,
  type BroadcastPreview,
  type BroadcastRead,
  type BroadcastResults,
  type BroadcastSummary,
  type ConsentRead,
  type ContactRead,
  type ContactView,
  type CreateApiKeyResult,
  type DnsRecord,
  type DomainRead,
  type EventView,
  type KeyRead,
  type ListContactView,
  type ListSummary,
  type MessageListItem,
  type MessageView,
  type PauseRead,
  type SegmentCount,
  type SegmentRead,
  type SegmentSummary,
  type SenderRead,
  type StatsView,
  type StreamStatus,
  type SuppressionRead,
  type TemplatePreview,
  type TemplateRead,
  type TemplateSummary,
  type UsageView,
} from "@altsend/core";
import { z } from "zod";

// What each route answers with, for the contract bundle (D-120). The routes return the objects
// that core builds, so each shape here is checked against the core type at the end of this file.
// `pnpm typecheck` fails when one changes and the other does not.

const time = z.iso.datetime();
const count = z.int();
const stream = z.enum(["transactional", "marketing"]);
const pauseReason = z.enum(["bounce_rate", "complaint_rate", "ses_block"]);
const subscriptionStatus = z.enum(["never_subscribed", "subscribed", "unsubscribed"]);
const messageStatus = z.enum(["queued", "sent", "delivered", "bounced", "complained", "failed"]);
const eventType = z.enum([
  "delivered",
  "hard_bounce",
  "soft_bounce",
  "complaint",
  "reject",
  "delivery_delay",
]);
const broadcastStatus = z.enum(["draft", "discarded", "sending", "sent", "cancelled"]);
const actorType = z.enum(["person", "agent", "key", "system"]);
const approvalStatus = z.enum(["pending", "approved", "rejected", "expired", "withdrawn"]);
const approvalMode = z.enum(["pending_approval", "blocked"]);
const byStream = z.strictObject({ transactional: count, marketing: count });

const messageItem = {
  id: z.string(),
  stream,
  status: messageStatus,
  from: z.string(),
  fromName: z.string().nullable(),
  replyTo: z.string().nullable(),
  tags: z.array(z.string()),
  to: z.string(),
  subject: z.string(),
  createdAt: time,
  sentAt: time.nullable(),
  failureCode: z.string().nullable(),
  broadcastId: z.string().nullable(),
};
export const messageListItem = z.strictObject(messageItem);
export const message = z.strictObject({
  ...messageItem,
  events: z.array(z.strictObject({ type: z.string(), occurredAt: time })),
});

export const event = z.strictObject({
  id: z.string(),
  messageId: z.string(),
  type: z.enum([...eventType.options, "opened", "clicked"]),
  occurredAt: time,
  likelyMachine: z.boolean(),
});

const contactView = {
  id: z.string(),
  email: z.string(),
  subscriptionStatus,
};
export const contactShort = z.strictObject(contactView);
export const contact = z.strictObject({
  ...contactView,
  // The details of the person (D-124).
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  attributes: z.record(z.string(), z.string()),
  createdAt: time,
});

export const consent = z.strictObject({
  id: z.string(),
  source: z.enum(["api", "form", "import", "dashboard"]),
  note: z.string().nullable(),
  createdAt: time,
});

export const suppression = z.strictObject({
  id: z.string(),
  email: z.string(),
  reason: z.enum(["unsubscribe", "bounce", "complaint", "manual", "soft_bounce"]),
  scope: z.enum(["all", "marketing"]),
  createdAt: time,
});

export const streamStatus = z.strictObject({
  stream,
  status: z.enum(["running", "paused"]),
  pause: z.strictObject({ id: z.string(), reason: pauseReason, pausedAt: time }).nullable(),
});

export const pause = z.strictObject({
  id: z.string(),
  stream,
  reason: pauseReason,
  pausedAt: time,
  liftedAt: time.nullable(),
});

export const sender = z.strictObject({
  id: z.string(),
  domainId: z.string(),
  fromEmail: z.string(),
  fromName: z.string(),
  createdAt: time,
});

export const domain = z.strictObject({
  id: z.string(),
  name: z.string(),
  status: z.enum(["pending", "verified", "failed", "removed"]),
  createdAt: time,
});

export const dnsRecord = z.strictObject({
  type: z.literal("CNAME"),
  name: z.string(),
  value: z.string(),
});

export const key = z.strictObject({
  id: z.string(),
  name: z.string(),
  last4: z.string(),
  scopes: z.array(z.string()),
  createdAt: time,
  revokedAt: time.nullable(),
  pausedAt: time.nullable(),
  approvalMode,
  dailyWriteLimit: count.nullable(),
  expiresAt: time.nullable(),
});

export const newKey = z.strictObject({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.enum(API_KEY_SCOPES)),
  last4: z.string(),
  approvalMode,
  dailyWriteLimit: count.nullable(),
  expiresAt: time.nullable(),
  secret: z.string(),
});

export const activity = z.strictObject({
  id: z.string(),
  actorType,
  actorId: z.string().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  createdAt: time,
});

export const approval = z.strictObject({
  id: z.string(),
  kind: z.enum([
    "broadcast_send",
    "release_hold",
    "contact_import",
    "delete_data",
    "merge_data",
    "domain_change",
  ]),
  status: approvalStatus,
  subjectType: z.string(),
  subjectId: z.string(),
  summary: z.string(),
  requestedByType: actorType,
  requestedById: z.string().nullable(),
  createdAt: time,
  decidedAt: time.nullable(),
  decidedById: z.string().nullable(),
  decisionNote: z.string().nullable(),
  usedAt: time.nullable(),
});

const broadcastSummaryFields = {
  id: z.string(),
  name: z.string(),
  senderId: z.string(),
  subject: z.string(),
  listId: z.string().nullable(),
  segmentId: z.string().nullable(),
  scheduledFor: time.nullable(),
  scheduleApproved: z.boolean(),
  wordsDeleted: z.boolean(),
  status: broadcastStatus,
  revision: count,
  createdAt: time,
  updatedAt: time,
};
export const broadcastSummary = z.strictObject(broadcastSummaryFields);
export const broadcastFields = {
  ...broadcastSummaryFields,
  bodyText: z.string(),
  bodyHtml: z.string().nullable(),
};
export const broadcast = z.strictObject(broadcastFields);

const templateSummaryFields = {
  id: z.string(),
  name: z.string(),
  subject: z.string(),
  createdAt: time,
  updatedAt: time,
};
export const templateSummary = z.strictObject(templateSummaryFields);
export const templateFields = {
  ...templateSummaryFields,
  bodyText: z.string(),
  bodyHtml: z.string().nullable(),
};
export const template = z.strictObject(templateFields);
export const templatePreview = z.strictObject({
  id: z.string(),
  subject: z.string(),
  text: z.string(),
  html: z.string().nullable(),
});

const segmentSummaryFields = {
  id: z.string(),
  name: z.string(),
  createdAt: time,
  updatedAt: time,
};
export const segmentSummary = z.strictObject(segmentSummaryFields);
const segmentCondition = z.union([
  z.strictObject({ type: z.literal("list"), listId: z.string() }),
  z.strictObject({
    type: z.literal("added"),
    since: z.string().optional(),
    until: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("attribute"),
    name: z.string(),
    op: z.enum(["equals", "not_equals"]),
    value: z.string(),
  }),
  z.strictObject({
    type: z.literal("attribute"),
    name: z.string(),
    op: z.enum(["exists", "missing"]),
  }),
  z.strictObject({
    type: z.literal("name"),
    field: z.enum(["firstName", "lastName"]),
    op: z.enum(["exists", "missing"]),
  }),
]);
export const segmentFields = {
  ...segmentSummaryFields,
  rule: z.strictObject({ conditions: z.array(segmentCondition) }),
};
export const segment = z.strictObject(segmentFields);
export const segmentCount = z.strictObject({
  id: z.string(),
  matching: count,
  reachable: count,
});

export const broadcastResults = z.strictObject({
  id: z.string(),
  status: z.string(),
  recipients: count,
  counts: z.record(
    z.enum(["queued", "sent", "delivered", "bounced", "complained", "failed"]),
    count,
  ),
  failures: z.array(z.strictObject({ code: z.string(), count })),
  engagement: z.strictObject({
    opened: count,
    clicked: count,
    likelyMachineOpened: count,
    likelyMachineClicked: count,
  }),
});

export const broadcastPreview = z.strictObject({
  id: z.string(),
  status: broadcastStatus,
  revision: count,
  from: z.strictObject({ name: z.string(), address: z.string() }),
  subject: z.string(),
  text: z.string(),
  html: z.string().nullable(),
  senderDomainVerified: z.boolean(),
  footer: z.strictObject({ text: z.string(), html: z.string().nullable() }),
  problems: z.array(z.strictObject({ code: z.string(), field: z.string(), message: z.string() })),
});

export const list = z.strictObject({
  id: z.string(),
  name: z.string(),
  memberCount: count,
  createdAt: time,
  updatedAt: time,
});

const statsCounts = {
  emails: z.strictObject({ total: count, byStatus: z.record(messageStatus, count) }),
  events: z.strictObject({ total: count, byType: z.record(eventType, count) }),
};
// Only with `include=engagement` (D-145). The same four numbers as the results of a broadcast.
const statsEngagement = z.strictObject({
  opened: count,
  clicked: count,
  likelyMachineOpened: count,
  likelyMachineClicked: count,
});
const statsGroup = z.strictObject({ ...statsCounts, engagement: statsEngagement.optional() });

export const stats = z.strictObject({
  since: time,
  until: time,
  ...statsCounts,
  engagement: statsEngagement.optional(),
  // Only with `interval=day` (D-121).
  days: z
    .array(
      z.strictObject({ day: z.string(), ...statsCounts, engagement: statsEngagement.optional() }),
    )
    .optional(),
  // Only with `groupBy=stream` (D-121).
  byStream: z.strictObject({ transactional: statsGroup, marketing: statsGroup }).optional(),
});

export const account = z.strictObject({ id: z.string(), name: z.string(), createdAt: time });

// The person who is signed in (D-139).
export const me = z.strictObject({
  userId: z.string(),
  accountId: z.string(),
  role: z.enum(["owner", "admin", "developer", "marketer"]),
  name: z.string(),
  email: z.string(),
  // Every account that the person belongs to, oldest place first (D-153).
  accounts: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      role: z.enum(["owner", "admin", "developer", "marketer"]),
    }),
  ),
});

// One invite to join the team (D-153). It never holds the token or the link.
export const invite = z.strictObject({
  id: z.string(),
  email: z.string(),
  role: z.enum(["admin", "developer", "marketer"]),
  status: z.enum(["pending", "accepted", "expired", "revoked"]),
  createdAt: time,
  expiresAt: time,
  acceptedAt: time.nullable(),
});

// One member of the team (D-149). The address is shown to the owners and the admins of the same
// account only.
export const member = z.strictObject({
  id: z.string(),
  accountId: z.string(),
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(["owner", "admin", "developer", "marketer"]),
  joinedAt: time,
});

export const limits = z.strictObject({
  activeContacts: z.strictObject({ limit: count.nullable() }),
  key: z.strictObject({
    approvalMode: z.enum(["pending_approval", "blocked"]),
    dailyWriteLimit: count.nullable(),
    usedToday: count,
    remainingToday: count.nullable(),
    expiresAt: time.nullable(),
  }),
});

export const sending = z.strictObject({
  domains: z.strictObject({ verified: count, pending: count, failed: count }),
  streams: z.array(streamStatus),
});

export const usage = z.strictObject({
  month: z.string(),
  since: time,
  until: time,
  activeContacts: z.strictObject({ total: count, byStream }),
  emails: z.strictObject({ total: count, byStream }),
  limit: count.nullable(),
  remaining: count.nullable(),
  overLimit: z.boolean(),
});

// ---- The check against core. Core holds times as dates, and JSON writes them as text. ----
// A field that may be left out reads `X | undefined` in a Zod shape, and `X` in a core type. The
// check ignores that one difference, and still checks the name, the type and the `?`.

type Wire<T> = T extends Date
  ? string
  : T extends readonly (infer Item)[]
    ? Wire<Item>[]
    : T extends object
      ? { [Name in keyof T]: Wire<Exclude<T[Name], undefined>> }
      : T;
type Exact<A, B> =
  (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Matches<Schema extends z.ZodType, Core> = Exact<Wire<z.infer<Schema>>, Wire<Core>>;
type AllTrue<T extends true[]> = T;

export type AnswersMatchCore = AllTrue<
  [
    Matches<typeof messageListItem, MessageListItem>,
    Matches<typeof message, MessageView>,
    Matches<typeof event, EventView>,
    Matches<typeof contactShort, ContactView>,
    Matches<typeof contactShort, ListContactView>,
    Matches<typeof contact, ContactRead>,
    Matches<typeof consent, ConsentRead>,
    Matches<typeof suppression, SuppressionRead>,
    Matches<typeof streamStatus, StreamStatus>,
    Matches<typeof pause, PauseRead>,
    Matches<typeof sender, SenderRead>,
    Matches<typeof domain, DomainRead>,
    Matches<typeof dnsRecord, DnsRecord>,
    Matches<typeof key, KeyRead>,
    Matches<typeof newKey, Extract<CreateApiKeyResult, { ok: true }>["key"]>,
    Matches<typeof activity, ActivityRead>,
    Matches<typeof approval, ApprovalRead>,
    Matches<typeof broadcastSummary, BroadcastSummary>,
    Matches<typeof broadcast, BroadcastRead>,
    Matches<typeof templateSummary, TemplateSummary>,
    Matches<typeof template, TemplateRead>,
    Matches<typeof templatePreview, TemplatePreview>,
    Matches<typeof segmentSummary, SegmentSummary>,
    Matches<typeof segment, SegmentRead>,
    Matches<typeof segmentCount, SegmentCount>,
    Matches<typeof broadcastResults, BroadcastResults>,
    Matches<typeof broadcastPreview, BroadcastPreview>,
    Matches<typeof list, ListSummary>,
    Matches<typeof stats, StatsView>,
    Matches<typeof usage, UsageView>,
  ]
>;
