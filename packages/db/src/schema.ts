import { generateId } from "@altsend/ids";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// `removed` is a domain that its owner took away (D-099). It never sends again. The row stays,
// because old emails and events point at it.
export const domainStatus = pgEnum("domain_status", ["pending", "verified", "failed", "removed"]);
export const subscriptionStatus = pgEnum("subscription_status", [
  "never_subscribed",
  "subscribed",
  "unsubscribed",
]);
export const suppressionReason = pgEnum("suppression_reason", [
  "unsubscribe",
  "bounce",
  "complaint",
  "manual",
  // Too many soft bounces in a row (D-135). It blocks marketing only.
  "soft_bounce",
]);
// What a suppression blocks. An unsubscribe or a run of soft bounces blocks marketing only. A
// bounce or a complaint blocks all mail. See D-016, D-017 and D-135.
export const suppressionScope = pgEnum("suppression_scope", ["all", "marketing"]);
export const stream = pgEnum("stream", ["transactional", "marketing"]);
export const messageStatus = pgEnum("message_status", [
  "queued",
  "sent",
  "delivered",
  "bounced",
  "complained",
  "failed",
]);
export const pauseReason = pgEnum("pause_reason", ["bounce_rate", "complaint_rate", "ses_block"]);
export const emailEventType = pgEnum("email_event_type", [
  "delivered",
  "hard_bounce",
  "soft_bounce",
  "complaint",
  "reject",
  "delivery_delay",
  // What a person did with a marketing email (D-136). We make these events ourselves, when the
  // picture or a link is fetched. They are not news from SES.
  "opened",
  "clicked",
]);
export const actorType = pgEnum("actor_type", ["person", "agent", "key", "system"]);
// The things a person must approve (CLAUDE.md, rule 2). Add a kind here when a new action needs the
// approval gate. Never remove or rename one: requests already hold them.
export const approvalKind = pgEnum("approval_kind", [
  "broadcast_send",
  "release_hold",
  "contact_import",
  "delete_data",
  "merge_data",
  "domain_change",
]);
// What a key does when its action needs a person to approve it (D-100). `pending_approval` asks:
// it saves a request for a person. `blocked` never asks: the action is refused.
export const keyApprovalMode = pgEnum("key_approval_mode", ["pending_approval", "blocked"]);
// Where a broadcast stands (D-101). `draft` can be edited and can be sent for approval. `discarded`
// was dropped by its maker and never sends. Later pieces add the states of a send. Never remove or
// rename one: rows already hold them.
// `sending` is set when a person has approved the send and the emails are saved (D-105).
// `sent` is set when no email of the broadcast is still queued (D-107). It means that every email
// was handed to SES or failed. It does not mean that every email arrived.
// `cancelled` is set when a key stops a broadcast that is sending (D-115). The emails that had
// not gone out fail, and the broadcast never sends again.
export const broadcastStatus = pgEnum("broadcast_status", [
  "draft",
  "discarded",
  "sending",
  "sent",
  "cancelled",
]);
// `expired` and `withdrawn` end a request that nobody decided on, or that was approved and never
// used (D-114). Neither one is open, so the one-open-request index lets a new request in.
export const approvalStatus = pgEnum("approval_status", [
  "pending",
  "approved",
  "rejected",
  "expired",
  "withdrawn",
]);
export const consentSource = pgEnum("consent_source", ["api", "form", "import", "dashboard"]);

// An account is a customer workspace. Every query on customer data is scoped to one.
export const accounts = pgTable("accounts", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => generateId("acc")),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

// A sending domain. Only a verified domain can send.
export const domains = pgTable(
  "domains",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("dom")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    name: text("name").notNull(),
    status: domainStatus("status").notNull().default("pending"),
    createdAt: createdAt(),
    // The three DKIM tokens that SES gave (D-099). The owner adds one CNAME record for each. They
    // are not secret: they are public DNS names. Null for a domain that SES never saw.
    dkimTokens: text("dkim_tokens").array(),
    // The last time we asked SES where the DNS check stands.
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (t) => [
    unique("domains_account_id_name_key").on(t.accountId, t.name),
    // Lets other tables link to (account, domain) together.
    unique("domains_account_id_id_key").on(t.accountId, t.id),
    check("domains_name_lowercase", sql`${t.name} = lower(${t.name})`),
  ],
);

// Who an email comes from: a from email on one of the account's domains, and a from name
// that people see in their inbox. See D-018 and D-020.
export const senderIdentities = pgTable(
  "sender_identities",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("snd")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    domainId: text("domain_id").notNull(),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("sender_identities_account_id_from_email_key").on(t.accountId, t.fromEmail),
    // So another table can point at a sender of the same account (D-101).
    unique("sender_identities_account_id_id_key").on(t.accountId, t.id),
    // The domain must belong to the same account as the sender identity.
    foreignKey({
      name: "sender_identities_domain_fk",
      columns: [t.accountId, t.domainId],
      foreignColumns: [domains.accountId, domains.id],
    }),
    check("sender_identities_from_email_lowercase", sql`${t.fromEmail} = lower(${t.fromEmail})`),
  ],
);

// An API key. The secret is shown once, when the key is made, and is never saved. Only its
// SHA-256 hash is kept, with the last 4 characters so a person can tell keys apart (D-034).
// A key has scopes and no role. A revoked key stays as a row, so the activity log still points
// at it.
export const apiKeys = pgTable(
  "api_keys",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("key")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull(),
    last4: text("last4").notNull(),
    scopes: text("scopes").array().notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // When the key stops working by itself, or null for never (D-117). Set when a key is rotated
    // with a time for the old key to stop. A key after this time is refused.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    // The controls of a key (D-100). The kill switch: while `paused_at` is set, the key is refused.
    // Only a person can clear it.
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    approvalMode: keyApprovalMode("approval_mode").notNull().default("pending_approval"),
    // The most changes this key may make in one UTC day, or null for no limit. Sending a
    // transactional email is never counted and never stopped by it (CLAUDE.md, rule 3).
    dailyWriteLimit: integer("daily_write_limit"),
    // The Idempotency-Key of the call that made the key (D-155), or null. The secret cannot be
    // given again, so a second call with the same key is refused and names this key.
    idempotencyKey: text("idempotency_key"),
  },
  (t) => [
    unique("api_keys_key_hash_key").on(t.keyHash),
    uniqueIndex("api_keys_idempotency_key")
      .on(t.accountId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check(
      "api_keys_daily_write_limit_range",
      sql`${t.dailyWriteLimit} is null or ${t.dailyWriteLimit} between 1 and 1000000`,
    ),
    index("api_keys_account_id_idx").on(t.accountId),
    check("api_keys_name_length", sql`char_length(${t.name}) between 1 and 100`),
    check("api_keys_last4_length", sql`char_length(${t.last4}) = 4`),
    check("api_keys_scopes_not_empty", sql`cardinality(${t.scopes}) > 0`),
  ],
);

// The free-mailbox sites (such as gmail.com) that may never be a sender. One list for the whole
// platform, so there is no account on a row. Edit the rows to change the list: no release is
// needed. The first rows come from the migration that made this table. See D-025 and D-027.
export const freeMailboxDomains = pgTable(
  "free_mailbox_domains",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("fmd")),
    domain: text("domain").notNull().unique("free_mailbox_domains_domain_key"),
    createdAt: createdAt(),
  },
  (t) => [check("free_mailbox_domains_domain_lowercase", sql`${t.domain} = lower(${t.domain})`)],
);

// A person we may email. A transactional send creates a contact as never_subscribed.
export const contacts = pgTable(
  "contacts",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("ctc")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    email: text("email").notNull(),
    subscriptionStatus: subscriptionStatus("subscription_status")
      .notNull()
      .default("never_subscribed"),
    // The details of a person (D-124). All optional. They are personal data: never logged.
    firstName: text("first_name"),
    lastName: text("last_name"),
    // Plain text fields that the customer names, such as `plan` or `company`. Keys and values
    // are checked in `packages/core` (`contact-details.ts`).
    attributes: jsonb("attributes").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique("contacts_account_id_email_key").on(t.accountId, t.email),
    unique("contacts_account_id_id_key").on(t.accountId, t.id),
    // For the contact list (D-059): one account's contacts, newest first, one page at a time.
    // Postgres reads this index backwards for "newest first".
    index("contacts_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
    // One spelling per address, so a different case cannot get around a block.
    check("contacts_email_lowercase", sql`${t.email} = lower(${t.email})`),
    check("contacts_attributes_object", sql`jsonb_typeof(${t.attributes}) = 'object'`),
    check(
      "contacts_name_length",
      sql`char_length(${t.firstName}) <= 100 and char_length(${t.lastName}) <= 100`,
    ),
  ],
);

// An address we must not email. Nothing re-adds a suppressed address.
export const suppressions = pgTable(
  "suppressions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("sup")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    email: text("email").notNull(),
    reason: suppressionReason("reason").notNull(),
    // The safe default is "all". Only an unsubscribe is "marketing".
    scope: suppressionScope("scope").notNull().default("all"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("suppressions_account_id_email_key").on(t.accountId, t.email),
    // For the suppression list (D-063): one account's entries, newest first, one page at a time.
    index("suppressions_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
    check("suppressions_email_lowercase", sql`${t.email} = lower(${t.email})`),
  ],
);

// Proof that a contact said yes to marketing mail. Rows are only added, never changed.
// Marketing goes only to contacts with a stored opt-in. See D-008.
export const consents = pgTable(
  "consents",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("cns")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    contactId: text("contact_id").notNull(),
    source: consentSource("source").notNull(),
    // Short free text about how the person agreed. Never a message body.
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    // The contact must belong to the same account as the consent.
    foreignKey({
      name: "consents_contact_fk",
      columns: [t.accountId, t.contactId],
      foreignColumns: [contacts.accountId, contacts.id],
    }),
    index("consents_account_id_contact_id_idx").on(t.accountId, t.contactId),
  ],
);

// One email to one address. The body is not stored here yet. See D-005.
export const messages = pgTable(
  "messages",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("msg")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    domainId: text("domain_id").notNull(),
    contactId: text("contact_id").notNull(),
    stream: stream("stream").notNull(),
    fromAddress: text("from_address").notNull(),
    // The name people saw in their inbox, copied from the sender identity when the email was
    // queued. Empty when the email was sent from a plain address. See D-021.
    fromName: text("from_name"),
    // Where a reply goes (D-134). Empty means the reply goes to the from address. One address,
    // lower case. Set when the email was queued.
    replyTo: text("reply_to"),
    // Words that the sender gave to group emails, such as `receipt` (D-134). At most 5, each 1 to
    // 40 characters. Empty for most emails. They hold no personal data by rule, and are never
    // logged.
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    subject: text("subject").notNull(),
    status: messageStatus("status").notNull().default("queued"),
    // Same key twice in one account is the same send. Many NULLs are allowed.
    idempotencyKey: text("idempotency_key"),
    // Set before the call to SES, by one worker only. A message with this set is never sent
    // again by the queue job, so a retry or a crash cannot send it twice. See D-030.
    sendingStartedAt: timestamp("sending_started_at", { withTimezone: true }),
    // When SES took the email, and the ID SES gave it. Both are set together.
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sesMessageId: text("ses_message_id"),
    // A short code for why the message is "failed", for example recipient_suppressed.
    // It holds no address and no text from SES.
    failureCode: text("failure_code"),
    // The last time a job for this message was put on the queue after the first one: when the
    // queue Worker held it, or when the sweep found it with no job. Empty until then. The sweep
    // treats a message as stale only when this and `created_at` are both old (D-036).
    lastQueuedAt: timestamp("last_queued_at", { withTimezone: true }),
    // The broadcast that this email belongs to (D-105). Empty for a transactional email.
    broadcastId: text("broadcast_id"),
    // When the body of this email was deleted from the body store (D-109). Empty while the body is
    // kept. It is set after the delete worked, so a failed delete is tried again.
    bodyDeletedAt: timestamp("body_deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    // The broadcast must belong to the same account as the email.
    foreignKey({
      name: "messages_broadcast_fk",
      columns: [t.accountId, t.broadcastId],
      foreignColumns: [broadcasts.accountId, broadcasts.id],
    }),
    // One contact gets one email of a broadcast, even if the send runs twice (D-105). It also
    // finds the emails of one broadcast.
    uniqueIndex("messages_broadcast_id_contact_id_idx")
      .on(t.broadcastId, t.contactId)
      .where(sql`${t.broadcastId} is not null`),
    // For the sweep: the messages that are still queued and that nobody has claimed.
    index("messages_sweep_idx")
      .on(t.createdAt)
      .where(sql`${t.status} = 'queued' and ${t.sendingStartedAt} is null`),
    // For the sweep that fails a claim nobody finished (D-036). Few rows match, so it stays small.
    index("messages_stuck_claim_idx")
      .on(t.sendingStartedAt)
      .where(sql`${t.status} = 'queued' and ${t.sendingStartedAt} is not null`),
    // For the body cleanup (D-109): the emails that ended and still have a body, oldest first.
    index("messages_body_cleanup_idx")
      .on(t.createdAt)
      .where(sql`${t.status} <> 'queued' and ${t.bodyDeletedAt} is null`),
    // A reply-to is one lower-case address (D-134), and a message has at most 5 tags.
    check("messages_reply_to_lowercase", sql`${t.replyTo} = lower(${t.replyTo})`),
    check("messages_tags_count", sql`cardinality(${t.tags}) <= 5`),
    // The domain and the contact must belong to the same account as the message.
    foreignKey({
      name: "messages_domain_fk",
      columns: [t.accountId, t.domainId],
      foreignColumns: [domains.accountId, domains.id],
    }),
    foreignKey({
      name: "messages_contact_fk",
      columns: [t.accountId, t.contactId],
      foreignColumns: [contacts.accountId, contacts.id],
    }),
    // For the email list (D-058): one account's emails, newest first, one page at a time.
    // Postgres reads this index backwards for "newest first".
    index("messages_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
    // For the usage count (D-104): the emails that SES took in a month, for one account. Emails
    // that were never sent have no time here and are not in the index.
    index("messages_account_id_sent_at_idx")
      .on(t.accountId, t.sentAt)
      .where(sql`${t.sentAt} is not null`),
    // For the emails of one contact (D-078): that contact's emails, newest first.
    index("messages_account_id_contact_id_created_at_idx").on(
      t.accountId,
      t.contactId,
      t.createdAt,
      t.id,
    ),
    // For the emails of one domain (D-085): that domain's emails, newest first.
    index("messages_account_id_domain_id_created_at_idx").on(
      t.accountId,
      t.domainId,
      t.createdAt,
      t.id,
    ),
    unique("messages_account_id_idempotency_key_key").on(t.accountId, t.idempotencyKey),
    // Lets other tables link to (account, message) together.
    unique("messages_account_id_id_key").on(t.accountId, t.id),
  ],
);

// What happened to one email after we sent it. SES events can repeat, arrive late or arrive
// out of order, so each one has a key from its source and is saved once. See D-012.
export const emailEvents = pgTable(
  "email_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("evt")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    messageId: text("message_id").notNull(),
    type: emailEventType("type").notNull(),
    // The key the source gave this event. The same key twice in one account is one event.
    sourceEventId: text("source_event_id").notNull(),
    // When it happened, as the source says. Not when we saved it.
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    // True when an open or a click looks like a program and not a person: a link scanner, a mail
    // privacy proxy, or a fetch that came too soon after the send (D-136). Such an event is saved
    // and shown, but nothing ever bills, suppresses or acts on it. Always false for SES news.
    likelyMachine: boolean("likely_machine").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    // The message must belong to the same account as the event.
    foreignKey({
      name: "email_events_message_fk",
      columns: [t.accountId, t.messageId],
      foreignColumns: [messages.accountId, messages.id],
    }),
    unique("email_events_account_id_source_event_id_key").on(t.accountId, t.sourceEventId),
    index("email_events_account_id_message_id_idx").on(t.accountId, t.messageId),
    // For the event search (D-060): one account's events, newest first, one page at a time.
    // Postgres reads this index backwards for "newest first".
    index("email_events_account_id_occurred_at_idx").on(t.accountId, t.occurredAt, t.id),
  ],
);

// A stream that is paused. Each stream pauses on its own: a marketing pause never touches
// transactional mail. Only one pause per stream is active at a time. See D-014.
export const streamPauses = pgTable(
  "stream_pauses",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("pau")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    stream: stream("stream").notNull(),
    reason: pauseReason("reason").notNull(),
    createdAt: createdAt(),
    // Set when a person lifts the pause (`liftStreamPause`, D-052). A pause with no value here is
    // active. The auto-pause check counts only mail sent after the latest lift.
    liftedAt: timestamp("lifted_at", { withTimezone: true }),
    // Set when the owners and admins were told about this pause (D-148). A pause with no value
    // here has not been told yet, and the alert job looks for it. The job sets it before it sends,
    // so a second run cannot tell them twice, and clears it again if no email could be sent.
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
  },
  (t) => [
    // One active pause per stream. Lifted pauses stay as history.
    uniqueIndex("stream_pauses_one_active_idx")
      .on(t.accountId, t.stream)
      .where(sql`${t.liftedAt} is null`),
    // For the pause history, newest first (D-069).
    index("stream_pauses_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
  ],
);

// A list of contacts (D-103): a name for a group of people, so a broadcast can go to one group.
// A list holds no consent. A contact on a list is emailed by marketing only when it has a stored
// opt-in and is not suppressed. The name is unique in an account, in any case.
export const lists = pgTable(
  "lists",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("lst")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("lists_account_id_id_key").on(t.accountId, t.id),
    uniqueIndex("lists_account_id_name_lower_idx").on(t.accountId, sql`lower(${t.name})`),
    // For the list of lists, newest first.
    index("lists_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
  ],
);

// Which contacts are on which list. A row is only a link, so it goes when the list or the
// contact goes. It is not a record of what we sent or of who agreed.
export const listMembers = pgTable(
  "list_members",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    listId: text("list_id").notNull(),
    contactId: text("contact_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "list_members_pkey", columns: [t.listId, t.contactId] }),
    // The list and the contact must belong to the same account as the link.
    foreignKey({
      name: "list_members_list_fk",
      columns: [t.accountId, t.listId],
      foreignColumns: [lists.accountId, lists.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "list_members_contact_fk",
      columns: [t.accountId, t.contactId],
      foreignColumns: [contacts.accountId, contacts.id],
    }).onDelete("cascade"),
    // For the contacts of one list, in the order they were added.
    index("list_members_account_id_list_id_created_at_idx").on(
      t.accountId,
      t.listId,
      t.createdAt,
      t.contactId,
    ),
  ],
);

// A saved rule for who a broadcast reaches (D-126): conditions on a contact that must all be true,
// such as "is on this list" or "plan is pro". The rule is JSON, checked in `packages/core`. A draft
// copies the rule when it uses a segment, so a later change to a segment never changes a draft that
// a person may have approved.
export const segments = pgTable(
  "segments",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("seg")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    // A name for people to tell segments apart.
    name: text("name").notNull(),
    rule: jsonb("rule").$type<{ conditions: unknown[] }>().notNull(),
    // So a repeat of the same create call gives the same segment.
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // So a broadcast can point at a segment of the same account.
    unique("segments_account_id_id_key").on(t.accountId, t.id),
    unique("segments_account_id_idempotency_key_key").on(t.accountId, t.idempotencyKey),
    // For the segment list, newest first.
    index("segments_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
    check("segments_rule_object", sql`jsonb_typeof(${t.rule}) = 'object'`),
  ],
);

// A broadcast: one marketing email that is prepared now and sent to many people later (D-101). A
// draft holds the words and who it comes from. Nothing here sends: a send needs a person to
// approve it first (CLAUDE.md, rule 2). The bodies are plain text columns, so a person can read
// what they approve. `revision` grows with every edit, and an approval names the revision, so an
// edit after a person approved needs a new approval.
export const broadcasts = pgTable(
  "broadcasts",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("bct")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    // A name for people to tell broadcasts apart. It is not the subject.
    name: text("name").notNull(),
    senderId: text("sender_id").notNull(),
    subject: text("subject").notNull(),
    bodyText: text("body_text").notNull(),
    bodyHtml: text("body_html"),
    // Who it goes to (D-103): the members of this list. Empty means every contact with a stored
    // opt-in. A list cannot be deleted while a broadcast points at it.
    listId: text("list_id"),
    // The segment it goes to (D-126), and a copy of its rule from the time the draft chose it. The
    // send and the count use the copy, so a change to the segment cannot widen an audience that a
    // person approved. Both are empty, or both are set.
    segmentId: text("segment_id"),
    audienceRule: jsonb("audience_rule").$type<{ conditions: unknown[] }>(),
    // When the draft is to be sent (D-127). It is part of the revision, so an approval is for one
    // time. Empty means "send when a key sends it".
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    // The approval of a person that was used to arm the schedule. Only the send code sets it, and
    // only after the approval gate said yes. While it is set, the draft cannot change, and the
    // timed job sends it when the time comes. The status stays `draft` until then.
    scheduleApprovalId: text("schedule_approval_id").references(() => approvalRequests.id),
    // Set when the retention job wiped the words of a broadcast that ended (D-128). The text is then
    // empty and the HTML is null. Only that job sets it, and only for a broadcast that sent, was
    // cancelled or was discarded, with no email still waiting to be sent.
    wordsDeletedAt: timestamp("words_deleted_at", { withTimezone: true }),
    status: broadcastStatus("status").notNull().default("draft"),
    revision: integer("revision").notNull().default(1),
    // So a repeat of the same create call gives the same draft.
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // So an email can point at a broadcast of the same account (D-105).
    unique("broadcasts_account_id_id_key").on(t.accountId, t.id),
    // The sender must belong to the same account as the broadcast.
    foreignKey({
      name: "broadcasts_sender_fk",
      columns: [t.accountId, t.senderId],
      foreignColumns: [senderIdentities.accountId, senderIdentities.id],
    }),
    foreignKey({
      name: "broadcasts_list_fk",
      columns: [t.accountId, t.listId],
      foreignColumns: [lists.accountId, lists.id],
    }),
    foreignKey({
      name: "broadcasts_segment_fk",
      columns: [t.accountId, t.segmentId],
      foreignColumns: [segments.accountId, segments.id],
    }),
    check(
      "broadcasts_segment_rule_together",
      sql`(${t.segmentId} is null) = (${t.audienceRule} is null)`,
    ),
    check(
      "broadcasts_schedule_needs_time",
      sql`${t.scheduleApprovalId} is null or ${t.scheduledFor} is not null`,
    ),
    unique("broadcasts_account_id_idempotency_key_key").on(t.accountId, t.idempotencyKey),
    check("broadcasts_revision_positive", sql`${t.revision} >= 1`),
    // For the timed job: the drafts that wait for their time.
    index("broadcasts_due_idx").on(t.scheduledFor).where(sql`${t.scheduleApprovalId} is not null`),
    // For the broadcast list, newest first.
    index("broadcasts_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
  ],
);

// A saved email: a subject and words with placeholders (D-125). A send or a broadcast draft can
// start from one. The words are copied when they are used, so a change to a template never changes
// a draft or an email that was made from it before.
export const templates = pgTable(
  "templates",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("tpl")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    // A name for people to tell templates apart. It is not the subject.
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    bodyText: text("body_text").notNull(),
    bodyHtml: text("body_html"),
    // So a repeat of the same create call gives the same template.
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("templates_account_id_idempotency_key_key").on(t.accountId, t.idempotencyKey),
    // For the template list, newest first.
    index("templates_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
  ],
);

// A request for a person to approve one action (D-098). An agent, a key or a person prepares the
// action and asks. Only a person who is an owner or an admin decides. The action then runs once
// and marks the approval as used. The subject is named by ID, never by an address or a body.
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("apr")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    kind: approvalKind("kind").notNull(),
    status: approvalStatus("status").notNull().default("pending"),
    // What the request is about: the kind of thing and its ID, for example a broadcast.
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    // A short plain sentence for the person who decides. It never holds an address or a body.
    summary: text("summary").notNull(),
    requestedByType: actorType("requested_by_type").notNull(),
    requestedById: text("requested_by_id"),
    createdAt: createdAt(),
    // Set when a person approves or rejects. `decidedById` is the user ID of that person.
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedById: text("decided_by_id"),
    decisionNote: text("decision_note"),
    // Set when the approved action ran. An approval is used once.
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [
    // One open request per action: pending, or approved and not yet used. A second ask for the
    // same action gets the first one.
    uniqueIndex("approval_requests_one_open_idx")
      .on(t.accountId, t.kind, t.subjectType, t.subjectId)
      .where(sql`${t.status} = 'pending' or (${t.status} = 'approved' and ${t.usedAt} is null)`),
    // For the approval list, newest first.
    index("approval_requests_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
  ],
);

// Every action by a person, an agent or a key.
export const activityLogEntries = pgTable(
  "activity_log_entries",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("act")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    actorType: actorType("actor_type").notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    createdAt: createdAt(),
  },
  (t) => [index("activity_log_entries_account_id_created_at_idx").on(t.accountId, t.createdAt)],
);

// People and sign-in (D-139). Better Auth owns these four tables and keeps its singular names
// (CLAUDE.md, Conventions). The property names are the ones that it reads and writes. The columns
// are in our `snake_case`. Our own code never writes to them: sign-in goes through `packages/auth`.
export const user = pgTable("user", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => generateId("usr")),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("ses")),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // The cookie holds this token. It is a secret: never log it.
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

// How a user signs in: a password here, or a provider later. This is not our `accounts` table (the
// workspace of a customer). The name is Better Auth's.
export const account = pgTable(
  "account",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("aut")),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    // A hash. Never the password.
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("account_user_id_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("vrf")),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

// How often one caller has hit a sign-in route, so that guessing passwords is slow. Better Auth
// reads and writes it. The key holds the network address of the caller and the path, so a row is
// personal data: keep it short-lived.
export const rateLimit = pgTable("rate_limit", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => generateId("rlm")),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

// The roles of D-016. An agent key never has one (CLAUDE.md, Conventions).
export const memberRole = pgEnum("member_role", ["owner", "admin", "developer", "marketer"]);

// Who belongs to which workspace, and with what role. One person can belong to many workspaces.
// The workspace of a signed-in person comes from this table and from nowhere else.
export const members = pgTable(
  "members",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("mem")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("members_account_id_user_id_key").on(t.accountId, t.userId),
    // To find the workspaces of a person.
    index("members_user_id_created_at_idx").on(t.userId, t.createdAt, t.id),
  ],
);

// An invite for a person to join a workspace (D-153). The address gets an email with a token. Only
// the SHA-256 hash of the token is kept, so a copy of this table cannot be used to join. An invite
// is open until it is accepted, revoked, or its time ends. The address is saved because the person
// must sign in with the same address to accept. It never goes in a log.
export const memberInvites = pgTable(
  "member_invites",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => generateId("inv")),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    // Lower case, as `normalizeEmail` writes it.
    email: text("email").notNull(),
    // Never `owner`: an owner is made by a change of role, not by an invite.
    role: memberRole("role").notNull(),
    tokenHash: text("token_hash").notNull(),
    invitedBy: text("invited_by").references(() => user.id, { onDelete: "set null" }),
    // The same key in the same account is the same invite (CLAUDE.md, Safe retries).
    idempotencyKey: text("idempotency_key"),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: text("accepted_by").references(() => user.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    unique("member_invites_token_hash_key").on(t.tokenHash),
    // One open invite for one address in one workspace. A new invite ends the old one first.
    uniqueIndex("member_invites_open_email_key")
      .on(t.accountId, t.email)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
    uniqueIndex("member_invites_idempotency_key")
      .on(t.accountId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    // The list of a workspace, newest first.
    index("member_invites_account_id_created_at_idx").on(t.accountId, t.createdAt, t.id),
    check("member_invites_email_lowercase", sql`${t.email} = lower(${t.email})`),
    check("member_invites_role_not_owner", sql`${t.role} <> 'owner'`),
  ],
);
