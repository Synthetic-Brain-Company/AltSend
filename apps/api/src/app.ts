import type {
  AcceptInviteResult,
  AddDomainResult,
  AddListContactsResult,
  AuthenticateResult,
  BlockAddressResult,
  BulkAddressResult,
  CancelBroadcastResult,
  ChangeBroadcastResult,
  ChangeContactInput,
  ChangeContactResult,
  ChangeKeyResult,
  ChangeKeySettingsInput,
  ChangeMemberRoleResult,
  ChangeSegmentResult,
  ChangeTemplateResult,
  CountSegmentResult,
  CreateApiKeyResult,
  CreateBroadcastDraftInput,
  CreateBroadcastDraftResult,
  CreateKeyAsInput,
  CreateListResult,
  CreateSegmentInput,
  CreateSegmentResult,
  CreateSenderResult,
  CreateTemplateInput,
  CreateTemplateResult,
  DecideApprovalResult,
  DeleteContactResult,
  DeleteListResult,
  DeleteSegmentResult,
  DeleteSenderResult,
  DeleteTemplateResult,
  DuplicateBroadcastResult,
  GetAccountResult,
  GetActivityEntryResult,
  GetApprovalResult,
  GetBroadcastResult,
  GetBroadcastResultsResult,
  GetContactResult,
  GetDomainRecordsResult,
  GetDomainResult,
  GetEventResult,
  GetKeyResult,
  GetLimitsResult,
  GetListResult,
  GetMessageResult,
  GetPauseResult,
  GetSegmentResult,
  GetSenderResult,
  GetSendingResult,
  GetStatsInput,
  GetStatsResult,
  GetStreamsResult,
  GetSuppressionResult,
  GetTemplateResult,
  GetUsageInput,
  GetUsageResult,
  ImportContactsInput,
  ImportContactsResult,
  InviteMemberInput,
  InviteRead,
  KeyCaller,
  LiftPauseByIdResult,
  ListApprovalsInput,
  ListApprovalsResult,
  ListBroadcastsInput,
  ListBroadcastsResult,
  ListConsentsInput,
  ListConsentsResult,
  ListContactListsInput,
  ListContactListsResult,
  ListContactsInput,
  ListContactsResult,
  ListDomainsInput,
  ListDomainsResult,
  ListInvitesInput,
  ListInvitesResult,
  ListKeysInput,
  ListKeysResult,
  ListListContactsInput,
  ListListContactsResult,
  ListListsInput,
  ListListsResult,
  ListMessagesInput,
  ListMessagesResult,
  ListPausesInput,
  ListPausesResult,
  ListSegmentsResult,
  ListSendersInput,
  ListSendersResult,
  ListSuppressionsInput,
  ListSuppressionsResult,
  ListTeamMembersInput,
  ListTeamMembersResult,
  ListTemplatesResult,
  MergeContactsResult,
  MyAccount,
  PersonCaller,
  PreviewBroadcastResult,
  PreviewTemplateResult,
  ReadActivityInput,
  ReadActivityResult,
  RemoveDomainResult,
  RemoveListContactResult,
  RemoveMemberResult,
  RenameListResult,
  RenameSenderResult,
  RequestBroadcastSendResult,
  RevokeInviteResult,
  RotateKeyInput,
  RotateKeyResult,
  ScheduleBroadcastResult,
  SearchEventsInput,
  SearchEventsResult,
  SendAsInput,
  SendBroadcastInput,
  SendBroadcastResult,
  SendTransactionalResult,
  UnsubscribeContactResult,
  UpdateBroadcastDraftInput,
  UpdateSegmentInput,
  UpdateTemplateInput,
  UpsertContactInput,
  UpsertContactResult,
  VerifyDomainResult,
  WithdrawApprovalResult,
} from "@altsend/core";
import { readerFor, writerFor } from "@altsend/core";
import { type Context, Hono } from "hono";
import { routePath } from "hono/route";
import { z } from "zod";
import { type ApiError, errorBody, statusFor } from "./errors.js";
import { isPersonReadable, isPersonWritable } from "./person-reads.js";

// A queue job is two IDs and nothing else (D-032).
export type Job = { accountId: string; messageId: string };

export type InviteDoorResult =
  { ok: true; invite: InviteRead; duplicate: boolean } | { ok: false; error: ApiError };

// The answer to "which person is calling" (D-139). A person calls with the cookie of a sign-in, not
// with a key. A key never has a role, and a person never has a scope.
export type PersonAuthResult =
  | { ok: true; person: PersonCaller; user: { id: string; name: string; email: string } }
  | { ok: false; error: ApiError };

// Everything the door needs from outside comes in here, so the tests never touch a database,
// R2 or a queue. The Worker (index.ts) builds the real ones.
export type AppDeps = {
  maxRequestBytes: number;
  authenticate: (secret: string) => Promise<AuthenticateResult>;
  // Reads the person from the whole request: the cookie, the method and the `Origin` header.
  authenticatePerson: (request: Request) => Promise<PersonAuthResult>;
  send: (caller: KeyCaller, input: SendAsInput) => Promise<SendTransactionalResult>;
  get: (caller: KeyCaller, input: { messageId: string }) => Promise<GetMessageResult>;
  list: (caller: KeyCaller, input: ListMessagesInput) => Promise<ListMessagesResult>;
  listContacts: (caller: KeyCaller, input: ListContactsInput) => Promise<ListContactsResult>;
  getContact: (caller: KeyCaller, input: { contactId: string }) => Promise<GetContactResult>;
  searchEvents: (caller: KeyCaller, input: SearchEventsInput) => Promise<SearchEventsResult>;
  listDomains: (caller: KeyCaller, input: ListDomainsInput) => Promise<ListDomainsResult>;
  getDomain: (caller: KeyCaller, input: { domainId: string }) => Promise<GetDomainResult>;
  createBroadcast: (
    caller: KeyCaller,
    input: CreateBroadcastDraftInput,
  ) => Promise<CreateBroadcastDraftResult>;
  listBroadcasts: (caller: KeyCaller, input: ListBroadcastsInput) => Promise<ListBroadcastsResult>;
  getBroadcast: (caller: KeyCaller, input: { broadcastId: string }) => Promise<GetBroadcastResult>;
  // What happened to the emails of one broadcast (D-107). It only reads.
  getBroadcastResults: (
    caller: KeyCaller,
    input: { broadcastId: string },
  ) => Promise<GetBroadcastResultsResult>;
  updateBroadcast: (
    caller: KeyCaller,
    input: UpdateBroadcastDraftInput,
  ) => Promise<ChangeBroadcastResult>;
  pullBackSendTime: (
    caller: KeyCaller,
    input: { broadcastId: string },
  ) => Promise<ChangeBroadcastResult>;
  discardBroadcast: (
    caller: KeyCaller,
    input: { broadcastId: string },
  ) => Promise<ChangeBroadcastResult>;
  requestBroadcastSend: (
    caller: KeyCaller,
    input: { broadcastId: string },
  ) => Promise<RequestBroadcastSendResult>;
  // Saves the emails of an approved broadcast. It never queues them (D-105).
  sendBroadcast: (caller: KeyCaller, input: SendBroadcastInput) => Promise<SendBroadcastResult>;
  scheduleBroadcast: (
    caller: KeyCaller,
    input: SendBroadcastInput,
  ) => Promise<ScheduleBroadcastResult>;
  cancelBroadcast: (
    caller: KeyCaller,
    input: { broadcastId: string },
  ) => Promise<CancelBroadcastResult>;
  // Copies a broadcast into a new draft (D-116).
  duplicateBroadcast: (
    caller: KeyCaller,
    input: { broadcastId: string; idempotencyKey?: string },
  ) => Promise<DuplicateBroadcastResult>;
  // Shows how a broadcast will read. It sends nothing (D-116).
  previewBroadcast: (
    caller: KeyCaller,
    input: { broadcastId: string },
  ) => Promise<PreviewBroadcastResult>;
  listContactLists: (
    caller: KeyCaller,
    input: ListContactListsInput,
  ) => Promise<ListContactListsResult>;
  // Queues emails of the marketing stream, one call for the whole send. The door cuts it into
  // batches that the queue takes.
  enqueueMarketing: (jobs: Job[]) => Promise<void>;
  createList: (caller: KeyCaller, input: { name: string }) => Promise<CreateListResult>;
  listLists: (caller: KeyCaller, input: ListListsInput) => Promise<ListListsResult>;
  getList: (caller: KeyCaller, input: { listId: string }) => Promise<GetListResult>;
  renameList: (
    caller: KeyCaller,
    input: { listId: string; name: string },
  ) => Promise<RenameListResult>;
  deleteList: (caller: KeyCaller, input: { listId: string }) => Promise<DeleteListResult>;
  deleteTemplate: (
    caller: KeyCaller,
    input: { templateId: string },
  ) => Promise<DeleteTemplateResult>;
  deleteSegment: (caller: KeyCaller, input: { segmentId: string }) => Promise<DeleteSegmentResult>;
  addListContacts: (
    caller: KeyCaller,
    input: { listId: string; contactIds: string[] },
  ) => Promise<AddListContactsResult>;
  removeListContact: (
    caller: KeyCaller,
    input: { listId: string; contactId: string },
  ) => Promise<RemoveListContactResult>;
  listListContacts: (
    caller: KeyCaller,
    input: ListListContactsInput,
  ) => Promise<ListListContactsResult>;
  getUsage: (caller: KeyCaller, input: Pick<GetUsageInput, "month">) => Promise<GetUsageResult>;
  // The three reads about the account (D-128).
  getAccount: (caller: KeyCaller) => Promise<GetAccountResult>;
  getLimits: (caller: KeyCaller) => Promise<GetLimitsResult>;
  getSending: (caller: KeyCaller) => Promise<GetSendingResult>;
  // The clock, for the default month of the usage route. Tests set it. The Worker leaves it out.
  now?: (() => Date) | undefined;
  createKey: (caller: KeyCaller, input: CreateKeyAsInput) => Promise<CreateApiKeyResult>;
  revokeKey: (caller: KeyCaller, input: { keyId: string }) => Promise<ChangeKeyResult>;
  pauseKey: (caller: KeyCaller, input: { keyId: string }) => Promise<ChangeKeyResult>;
  // Swaps a key for a new one with the same scopes and controls (D-117).
  rotateKey: (caller: KeyCaller, input: RotateKeyInput) => Promise<RotateKeyResult>;
  // Renames a key, or sets an earlier time for it to stop (D-118).
  changeKey: (caller: KeyCaller, input: ChangeKeySettingsInput) => Promise<ChangeKeyResult>;
  addDomain: (caller: KeyCaller, input: { name: string }) => Promise<AddDomainResult>;
  verifyDomain: (caller: KeyCaller, input: { domainId: string }) => Promise<VerifyDomainResult>;
  removeDomain: (caller: KeyCaller, input: { domainId: string }) => Promise<RemoveDomainResult>;
  getDomainRecords: (
    caller: KeyCaller,
    input: { domainId: string },
  ) => Promise<GetDomainRecordsResult>;
  getStats: (caller: KeyCaller, input: GetStatsInput) => Promise<GetStatsResult>;
  listSuppressions: (
    caller: KeyCaller,
    input: ListSuppressionsInput,
  ) => Promise<ListSuppressionsResult>;
  getStreams: (caller: KeyCaller) => Promise<GetStreamsResult>;
  listSenders: (caller: KeyCaller, input: ListSendersInput) => Promise<ListSendersResult>;
  readActivity: (caller: KeyCaller, input: ReadActivityInput) => Promise<ReadActivityResult>;
  listKeys: (caller: KeyCaller, input: ListKeysInput) => Promise<ListKeysResult>;
  listApprovals: (caller: KeyCaller, input: ListApprovalsInput) => Promise<ListApprovalsResult>;
  getApproval: (caller: KeyCaller, input: { approvalId: string }) => Promise<GetApprovalResult>;
  withdrawApproval: (
    caller: KeyCaller,
    input: { approvalId: string },
  ) => Promise<WithdrawApprovalResult>;
  // The routes for a person (D-140). Only a person who is an owner or an admin may decide. Core
  // checks the role, so the dashboard, the API and the MCP server cannot skip it.
  approveApproval: (
    caller: PersonCaller,
    input: { approvalId: string; note?: string | undefined },
  ) => Promise<DecideApprovalResult>;
  rejectApproval: (
    caller: PersonCaller,
    input: { approvalId: string; note?: string | undefined },
  ) => Promise<DecideApprovalResult>;
  liftPause: (caller: PersonCaller, input: { pauseId: string }) => Promise<LiftPauseByIdResult>;
  // The invite routes (D-153). The Worker makes the invite, then saves the email that carries the
  // token. The token never comes back here: the answer holds the invite and nothing else.
  inviteMember: (caller: PersonCaller, input: InviteMemberInput) => Promise<InviteDoorResult>;
  listInvites: (caller: PersonCaller, input: ListInvitesInput) => Promise<ListInvitesResult>;
  revokeInvite: (caller: PersonCaller, input: { inviteId: string }) => Promise<RevokeInviteResult>;
  acceptInvite: (caller: PersonCaller, input: { token: string }) => Promise<AcceptInviteResult>;
  // Every account that a person belongs to, for `GET /v1/me` (D-153).
  listMyAccounts: (userId: string) => Promise<MyAccount[]>;
  // The team routes (D-149). For a person only, and only an owner or an admin. Core checks the
  // role and the three rules about owners, so the dashboard, the API and the MCP server cannot
  // skip them.
  listTeamMembers: (
    caller: PersonCaller,
    input: ListTeamMembersInput,
  ) => Promise<ListTeamMembersResult>;
  changeMemberRole: (
    caller: PersonCaller,
    input: { memberId: string; role: string },
  ) => Promise<ChangeMemberRoleResult>;
  removeMember: (caller: PersonCaller, input: { memberId: string }) => Promise<RemoveMemberResult>;
  listConsents: (caller: KeyCaller, input: ListConsentsInput) => Promise<ListConsentsResult>;
  listPauses: (caller: KeyCaller, input: ListPausesInput) => Promise<ListPausesResult>;
  getSender: (caller: KeyCaller, input: { senderId: string }) => Promise<GetSenderResult>;
  createSender: (
    caller: KeyCaller,
    input: { domainId: string; fromEmail: string; fromName: string },
  ) => Promise<CreateSenderResult>;
  renameSender: (
    caller: KeyCaller,
    input: { senderId: string; fromName: string },
  ) => Promise<RenameSenderResult>;
  deleteSender: (caller: KeyCaller, input: { senderId: string }) => Promise<DeleteSenderResult>;
  getPause: (caller: KeyCaller, input: { pauseId: string }) => Promise<GetPauseResult>;
  getEvent: (caller: KeyCaller, input: { eventId: string }) => Promise<GetEventResult>;
  getActivityEntry: (
    caller: KeyCaller,
    input: { entryId: string },
  ) => Promise<GetActivityEntryResult>;
  getKey: (caller: KeyCaller, input: { keyId: string }) => Promise<GetKeyResult>;
  getSuppression: (
    caller: KeyCaller,
    input: { suppressionId: string },
  ) => Promise<GetSuppressionResult>;
  enqueue: (job: Job) => Promise<void>;
  upsertContact: (caller: KeyCaller, input: UpsertContactInput) => Promise<UpsertContactResult>;
  // Saved rules for who a broadcast reaches (D-126).
  createSegment: (caller: KeyCaller, input: CreateSegmentInput) => Promise<CreateSegmentResult>;
  listSegments: (
    caller: KeyCaller,
    input: { limit?: number; cursor?: string },
  ) => Promise<ListSegmentsResult>;
  getSegment: (caller: KeyCaller, input: { segmentId: string }) => Promise<GetSegmentResult>;
  updateSegment: (caller: KeyCaller, input: UpdateSegmentInput) => Promise<ChangeSegmentResult>;
  countSegment: (caller: KeyCaller, input: { segmentId: string }) => Promise<CountSegmentResult>;
  // Saved emails with placeholders (D-125).
  createTemplate: (caller: KeyCaller, input: CreateTemplateInput) => Promise<CreateTemplateResult>;
  listTemplates: (
    caller: KeyCaller,
    input: { limit?: number; cursor?: string },
  ) => Promise<ListTemplatesResult>;
  getTemplate: (caller: KeyCaller, input: { templateId: string }) => Promise<GetTemplateResult>;
  updateTemplate: (caller: KeyCaller, input: UpdateTemplateInput) => Promise<ChangeTemplateResult>;
  previewTemplate: (
    caller: KeyCaller,
    input: { templateId: string; values?: Record<string, string> },
  ) => Promise<PreviewTemplateResult>;
  changeContactDetails: (
    caller: KeyCaller,
    input: ChangeContactInput,
  ) => Promise<ChangeContactResult>;
  blockAddress: (caller: KeyCaller, input: { email: string }) => Promise<BlockAddressResult>;
  blockAddresses: (caller: KeyCaller, input: { emails: string[] }) => Promise<BulkAddressResult>;
  unsubscribeContacts: (
    caller: KeyCaller,
    input: { contactIds: string[] },
  ) => Promise<BulkAddressResult>;
  unsubscribeContact: (
    caller: KeyCaller,
    input: { contactId: string },
  ) => Promise<UnsubscribeContactResult>;
  importContacts: (caller: KeyCaller, input: ImportContactsInput) => Promise<ImportContactsResult>;
  deleteContact: (caller: KeyCaller, input: { contactId: string }) => Promise<DeleteContactResult>;
  mergeContacts: (
    caller: KeyCaller,
    input: { contactId: string; intoId: string },
  ) => Promise<MergeContactsResult>;
};

// The body of POST /v1/emails. Unknown fields are refused, so a typo is not ignored in silence.
// Core checks the rest: the addresses, the subject, the body, the sender.
// With a `templateId` (D-125), the subject and the words come from the template, filled with
// `values`. Core refuses a call that has both.
export const sendEmailSchema = z
  .strictObject({
    from: z.string().optional(),
    senderId: z.string().optional(),
    to: z.string(),
    replyTo: z.string().optional(),
    tags: z.array(z.string()).optional(),
    subject: z.string().optional(),
    text: z.string().optional(),
    html: z.string().optional(),
    templateId: z.string().optional(),
    values: z.record(z.string(), z.string()).optional(),
  })
  .refine((email) => email.subject !== undefined || email.templateId !== undefined, {
    message: "is required, unless you send a templateId",
    path: ["subject"],
  });

// The body of POST /v1/templates/{id}/preview (D-137). It can be `{}`. Core checks the values, in the
// same way as for a send.
// The body of an approve or a reject (D-140). The note is optional and short. Core checks it.
export const decideApprovalSchema = z.strictObject({ note: z.string().optional() });

export const previewTemplateSchema = z.strictObject({
  values: z.record(z.string(), z.string()).optional(),
});

// The most emails in one call of POST /v1/emails/batch (D-119).
export const MAX_BATCH_EMAILS = 100;
// The body of POST /v1/emails/batch: 1 to MAX_BATCH_EMAILS emails, each as in POST /v1/emails. The
// route checks each email with `sendEmailSchema` before the first one is saved, so a typo in the
// last one saves nothing, and the error names the email by its position.
export const sendBatchSchema = z.strictObject({
  emails: z.array(z.unknown()).min(1).max(MAX_BATCH_EMAILS),
});

// The body of POST /v1/contacts (D-056). Unknown fields are refused. Core checks the address, the
// note and the scopes.
export const addDomainSchema = z.strictObject({ name: z.string() });

// The body of POST /v1/broadcasts (D-101). Core checks the values: lengths and characters. An
// unknown field is refused, so a typo does not go unseen.
// With a `templateId` (D-125), the subject and the words that are left out come from the template.
export const createBroadcastSchema = z.strictObject({
  name: z.string(),
  senderId: z.string(),
  subject: z.string().optional(),
  bodyText: z.string().optional(),
  bodyHtml: z.string().nullable().optional(),
  listId: z.string().nullable().optional(),
  // A segment of the account (D-126). The draft copies its rule.
  segmentId: z.string().nullable().optional(),
  // When to send it (D-127), a time with a zone. Core checks the time.
  scheduledFor: z.string().nullable().optional(),
  templateId: z.string().optional(),
});

// The rule of a segment (D-126), as the route reads it: an object with a list of conditions, each
// one an object. Core checks the rest: the types, the values, the lists and the count of the
// conditions. It gives one plain error, with the field, for every way that a rule can be wrong.
const segmentRuleShape = z.strictObject({
  conditions: z.array(z.record(z.string(), z.unknown())),
});

// The body of POST /v1/segments (D-126). Core checks the name and the rule.
export const createSegmentSchema = z.strictObject({
  name: z.string(),
  rule: segmentRuleShape,
});

// The body of PATCH /v1/segments/{id}. At least one field. Only the fields that are sent change.
export const updateSegmentSchema = z
  .strictObject({
    name: z.string().optional(),
    rule: segmentRuleShape.optional(),
  })
  .refine((body) => body.name !== undefined || body.rule !== undefined, {
    message: "must have a name or a rule",
  });

// The query of GET /v1/segments (D-126): a page and nothing else.
export const listSegmentsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
});

// The body of POST /v1/templates (D-125). Core checks the lengths, the characters and the
// placeholders.
export const createTemplateSchema = z.strictObject({
  name: z.string(),
  subject: z.string(),
  bodyText: z.string(),
  bodyHtml: z.string().nullable().optional(),
});

// The body of PATCH /v1/templates/{id}. At least one field. Only the fields that are sent change.
export const updateTemplateSchema = z
  .strictObject({
    name: z.string().optional(),
    subject: z.string().optional(),
    bodyText: z.string().optional(),
    bodyHtml: z.string().nullable().optional(),
  })
  .refine(
    (body) =>
      body.name !== undefined ||
      body.subject !== undefined ||
      body.bodyText !== undefined ||
      body.bodyHtml !== undefined,
    { message: "must have a name, a subject, a bodyText or a bodyHtml" },
  );

// The query of GET /v1/templates (D-125): a page and nothing else.
export const listTemplatesQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
});

// The body of PATCH /v1/broadcasts/{id}. Only the fields that are sent change.
export const updateBroadcastSchema = z.strictObject({
  name: z.string().optional(),
  senderId: z.string().optional(),
  subject: z.string().optional(),
  bodyText: z.string().optional(),
  bodyHtml: z.string().nullable().optional(),
  listId: z.string().nullable().optional(),
  segmentId: z.string().nullable().optional(),
  scheduledFor: z.string().nullable().optional(),
});

// The body of POST /v1/lists and PATCH /v1/lists/{id} (D-103). Core checks the name.
export const listNameSchema = z.strictObject({ name: z.string() });

// The body of POST /v1/lists/{id}/contacts. Core checks the count and the IDs.
export const addListContactsSchema = z.strictObject({ contactIds: z.array(z.string()) });

// The body of POST /v1/contacts/{id}/merge (D-133): the contact that stays. Core checks the ID.
export const mergeContactsSchema = z.strictObject({ into: z.string() });

// The details of a contact (D-124). `null` removes one. Core checks the lengths and the names.
const contactDetailsShape = {
  firstName: z.string().nullable().optional(),
  lastName: z.string().nullable().optional(),
  attributes: z.record(z.string(), z.string().nullable()).optional(),
};

// The body of POST /v1/contacts/import (D-102). Core checks the count, the addresses and the note.
export const importContactsSchema = z.strictObject({
  contacts: z.array(z.strictObject({ email: z.string(), ...contactDetailsShape })),
  listId: z.string().optional(),
  subscribe: z.boolean().optional(),
  consentNote: z.string().optional(),
});

export const blockAddressSchema = z.strictObject({ email: z.string() });
export const createSenderSchema = z.strictObject({
  domainId: z.string(),
  fromEmail: z.string(),
  fromName: z.string(),
});
export const renameSenderSchema = z.strictObject({ fromName: z.string() });
export const blockAddressesSchema = z.strictObject({ emails: z.array(z.string()) });
export const unsubscribeContactsSchema = z.strictObject({ contactIds: z.array(z.string()) });

export const upsertContactSchema = z.strictObject({
  email: z.string(),
  subscribe: z.boolean().optional(),
  consentNote: z.string().optional(),
  ...contactDetailsShape,
});

// The body of PATCH /v1/contacts/{id} (D-124). At least one field. Core checks the values.
export const changeContactSchema = z
  .strictObject(contactDetailsShape)
  .refine(
    (body) =>
      body.firstName !== undefined || body.lastName !== undefined || body.attributes !== undefined,
    { message: "must have a firstName, a lastName or attributes" },
  );

// A time in a query: UTC, to the second, with up to three digits after it. No other zone and no
// other shape, so every program writes it the same way. The pattern checks the shape. The check
// below it makes sure that the time is a real one: a time that JavaScript would move (30
// February, 24:00:00) or cannot read (month 13, minute 60) is refused.
const QUERY_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export const queryTime = z
  .string()
  .regex(QUERY_TIME, "must be a UTC time such as 2026-12-22T09:00:00Z")
  // Date.parse moves 30 February to 2 March. A time that moves is not a real time.
  .refine((value) => {
    const ms = Date.parse(value);
    return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19);
  }, "must be a real time");

// The body of POST /v1/keys/{id}/rotate (D-117). Send {} to stop the old key at once.
export const rotateKeySchema = z.strictObject({ oldKeyExpiresAt: queryTime.optional() });

// The body of POST /v1/keys (D-100). Core checks the values: the scopes, the mode, the limit and
// that the time to stop (D-118) is in the future.
export const createKeySchema = z.strictObject({
  name: z.string(),
  scopes: z.array(z.string()),
  approvalMode: z.string().optional(),
  dailyWriteLimit: z.number().nullable().optional(),
  expiresAt: queryTime.optional(),
});

// The body of PATCH /v1/keys/{id} (D-118). At least one field. Core checks the name and the time.
export const changeKeySchema = z
  .strictObject({ name: z.string().optional(), expiresAt: queryTime.optional() })
  .refine((body) => body.name !== undefined || body.expiresAt !== undefined, {
    message: "must have a name or an expiresAt",
  });

// The query of GET /v1/emails (D-058). Unknown names are refused, like unknown body fields. The
// limit is digits only, so "2.5" and "1e1" are not read as numbers. Core checks the range and the
// cursor.
export const listEmailsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  status: z.enum(["queued", "sent", "delivered", "bounced", "complained", "failed"]).optional(),
  stream: z.enum(["transactional", "marketing"]).optional(),
  failureCode: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,63}$/, "must be a failure code")
    .optional(),
  contactId: z
    .string()
    .regex(/^ctc_[0-9A-Za-z]{24}$/, "must be a contact ID")
    .optional(),
  domainId: z
    .string()
    .regex(/^dom_[0-9A-Za-z]{24}$/, "must be a domain ID")
    .optional(),
  broadcastId: z
    .string()
    .regex(/^bct_[0-9A-Za-z]{24}$/, "must be a broadcast ID")
    .optional(),
  tag: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/, "must be a tag")
    .optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/contacts (D-059). The same rules as the email list.
export const listContactsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  subscriptionStatus: z.enum(["never_subscribed", "subscribed", "unsubscribed"]).optional(),
  listId: z
    .string()
    .regex(/^lst_[0-9A-Za-z]{24}$/, "must be a list ID")
    .optional(),
  segmentId: z
    .string()
    .regex(/^seg_[0-9A-Za-z]{24}$/, "must be a segment ID")
    .optional(),
  blocked: z.enum(["true", "false"]).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/team/members (D-149). The same rules as the other lists.
export const listTeamMembersQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
});

// The body of POST /v1/team/members/{id}/role (D-149). Core checks that the role is one of the four.
export const changeMemberRoleSchema = z.strictObject({ role: z.string().min(1).max(40) });

// The query of GET /v1/streams/pauses (D-069). The same rules as the other lists.
export const listPausesQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  stream: z.enum(["transactional", "marketing"]).optional(),
  reason: z.enum(["bounce_rate", "complaint_rate", "ses_block"]).optional(),
  status: z.enum(["active", "lifted"]).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
  liftedSince: queryTime.optional(),
  liftedUntil: queryTime.optional(),
});

// The query of GET /v1/team/invites (D-153). The same rules as the other lists.
export const listInvitesQuery = listTeamMembersQuery;

// The body of POST /v1/team/invites (D-153). Core checks the address and the role.
export const createInviteSchema = z.strictObject({
  email: z.string().min(1).max(320),
  role: z.string().min(1).max(40),
});

// The body of POST /v1/invites/accept (D-153).
export const acceptInviteSchema = z.strictObject({ token: z.string().min(1).max(200) });

// The query of GET /v1/contacts/{id}/consents (D-068). The same rules as the other lists.
export const listConsentsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  source: z.enum(["api", "form", "import", "dashboard"]).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/keys (D-067). The same rules as the other lists.
export const listKeysQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  status: z.enum(["active", "revoked"]).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/broadcasts (D-101). The same rules as the other lists.
export const listBroadcastsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  status: z.enum(["draft", "discarded", "sending", "sent", "cancelled"]).optional(),
  senderId: z
    .string()
    .regex(/^snd_[0-9A-Za-z]{24}$/, "must be a sender ID")
    .optional(),
  listId: z
    .string()
    .regex(/^lst_[0-9A-Za-z]{24}$/, "must be a list ID")
    .optional(),
  // The state of the send time (D-130).
  schedule: z.enum(["none", "needs_approval", "armed"]).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/lists (D-103). The same rules as the other lists.
export const listListsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/lists/{id}/contacts.
export const listListContactsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
});

// The query of GET /v1/contacts/{id}/lists (D-116).
export const listContactListsQuery = listListContactsQuery;

// The query of GET /v1/approvals (D-098). The same rules as the other lists.
export const listApprovalsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  status: z.enum(["pending", "approved", "rejected", "expired", "withdrawn"]).optional(),
  kind: z
    .enum([
      "broadcast_send",
      "release_hold",
      "contact_import",
      "delete_data",
      "merge_data",
      "domain_change",
    ])
    .optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// A name or an ID in the activity filters: letters, digits, dots, dashes and underscores. The log
// holds nothing else in these fields, and a narrow set keeps odd text out of the query.
const ACTIVITY_TEXT = /^[A-Za-z0-9_.-]{1,100}$/;

// The query of GET /v1/activity (D-066). The same rules as the other lists.
export const readActivityQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  actorType: z.enum(["person", "agent", "key", "system"]).optional(),
  actorId: z.string().regex(ACTIVITY_TEXT, "must be an actor ID").optional(),
  action: z.string().regex(ACTIVITY_TEXT, "must be an action name").optional(),
  targetType: z.string().regex(ACTIVITY_TEXT, "must be a target type").optional(),
  targetId: z.string().regex(ACTIVITY_TEXT, "must be a target ID").optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/senders (D-065). The same rules as the other lists.
export const listSendersQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  domainId: z
    .string()
    .regex(/^dom_[0-9A-Za-z]{24}$/, "must be a domain ID")
    .optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// GET /v1/streams (D-064) takes no query. Any name is refused, as for the other routes.
export const getStreamsQuery = z.strictObject({});
export const getAccountQuery = z.strictObject({});

// The query of GET /v1/suppressions (D-063). The same rules as the other lists.
export const listSuppressionsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  reason: z.enum(["unsubscribe", "bounce", "complaint", "manual", "soft_bounce"]).optional(),
  scope: z.enum(["all", "marketing"]).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/stats (D-062). Both times are needed: there is no default time, so an
// answer never depends on the day that the question was asked.
export const getStatsQuery = z.strictObject({
  since: queryTime,
  until: queryTime,
  domainId: z
    .string()
    .regex(/^dom_[0-9A-Za-z]{24}$/, "must be a domain ID")
    .optional(),
  stream: z.enum(["transactional", "marketing"]).optional(),
  contactId: z
    .string()
    .regex(/^ctc_[0-9A-Za-z]{24}$/, "must be a contact ID")
    .optional(),
  broadcastId: z
    .string()
    .regex(/^bct_[0-9A-Za-z]{24}$/, "must be a broadcast ID")
    .optional(),
  // Also count each UTC day, or each stream, on its own (D-121). One value each for now.
  interval: z.enum(["day"]).optional(),
  groupBy: z.enum(["stream"]).optional(),
  // Also count opens and clicks (D-145). One value for now. Without it, the answer is as before.
  include: z.enum(["engagement"]).optional(),
});

// The query of GET /v1/usage (D-104). The month is "2026-12", in UTC. Core checks that it is a real
// month. Without it, the answer is for the month that is running now.
export const getUsageQuery = z.strictObject({
  month: z.string().optional(),
});

// The query of GET /v1/domains (D-061). The same rules as the other lists.
export const listDomainsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  status: z.enum(["pending", "verified", "failed", "removed"]).optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// The query of GET /v1/events (D-060). The same rules as the email list.
export const searchEventsQuery = z.strictObject({
  limit: z
    .string()
    .regex(/^\d{1,4}$/, "must be a whole number")
    .optional(),
  cursor: z.string().max(200).optional(),
  type: z
    .enum([
      "delivered",
      "hard_bounce",
      "soft_bounce",
      "complaint",
      "reject",
      "delivery_delay",
      "opened",
      "clicked",
    ])
    .optional(),
  likelyMachine: z.enum(["true", "false"]).optional(),
  messageId: z
    .string()
    .regex(/^msg_[0-9A-Za-z]{24}$/, "must be an email ID")
    .optional(),
  contactId: z
    .string()
    .regex(/^ctc_[0-9A-Za-z]{24}$/, "must be a contact ID")
    .optional(),
  domainId: z
    .string()
    .regex(/^dom_[0-9A-Za-z]{24}$/, "must be a domain ID")
    .optional(),
  stream: z.enum(["transactional", "marketing"]).optional(),
  broadcastId: z
    .string()
    .regex(/^bct_[0-9A-Za-z]{24}$/, "must be a broadcast ID")
    .optional(),
  since: queryTime.optional(),
  until: queryTime.optional(),
});

// Visible ASCII, 1 to 255 characters.
// An email ID is "msg_" and 24 letters or digits. Anything else cannot be one of ours, so it gets
// the same answer as an email that does not exist, without a database call.
const MESSAGE_ID = /^msg_[0-9A-Za-z]{24}$/;
const CONTACT_ID = /^ctc_[0-9A-Za-z]{24}$/;
const DOMAIN_ID = /^dom_[0-9A-Za-z]{24}$/;
const SENDER_ID = /^snd_[0-9A-Za-z]{24}$/;
const SUPPRESSION_ID = /^sup_[0-9A-Za-z]{24}$/;
const KEY_ID = /^key_[0-9A-Za-z]{24}$/;
const BROADCAST_ID = /^bct_[0-9A-Za-z]{24}$/;
const APPROVAL_ID = /^apr_[0-9A-Za-z]{24}$/;
const ACTIVITY_ID = /^act_[0-9A-Za-z]{24}$/;
const EVENT_ID = /^evt_[0-9A-Za-z]{24}$/;
const PAUSE_ID = /^pau_[0-9A-Za-z]{24}$/;
const MEMBER_ID = /^mem_[0-9A-Za-z]{24}$/;
const SEGMENT_ID = /^seg_[0-9A-Za-z]{24}$/;
const INVITE_ID = /^inv_[0-9A-Za-z]{24}$/;
const INVITE_NOT_FOUND: ApiError = {
  code: "invite_not_found",
  message: "No invite with this ID. Check the ID and try again.",
  field: "id",
};
const MEMBER_NOT_FOUND: ApiError = {
  code: "member_not_found",
  message: "No team member with this ID. Check the ID and try again.",
  field: "id",
};
const SEGMENT_NOT_FOUND: ApiError = {
  code: "segment_not_found",
  message: "No segment with this ID. Check the ID and try again.",
  field: "id",
};
const WRITE_SEGMENTS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot change segments. Use a key with the segments:write scope.",
};
const READ_ACCOUNT_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot read the account. Use a key with the account:read scope.",
};
const READ_SEGMENTS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot read segments. Use a key with the segments:read scope.",
};
const TEMPLATE_ID = /^tpl_[0-9A-Za-z]{24}$/;
const TEMPLATE_NOT_FOUND: ApiError = {
  code: "template_not_found",
  message: "No template with this ID. Check the ID and try again.",
  field: "id",
};
const WRITE_TEMPLATES_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot change templates. Use a key with the templates:write scope.",
};
const READ_TEMPLATES_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot read templates. Use a key with the templates:read scope.",
};
const WRITE_BROADCASTS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot change broadcasts. Use a key with the broadcasts:write scope.",
};
const SEND_BROADCASTS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot send broadcasts. Use a key with the broadcasts:send scope.",
};
const READ_BROADCASTS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot read broadcasts. Use a key with the broadcasts:read scope.",
};
const BROADCAST_NOT_FOUND: ApiError = {
  code: "broadcast_not_found",
  message: "No broadcast with this ID. Check the ID and try again.",
  field: "id",
};
const LIST_ID = /^lst_[0-9A-Za-z]{24}$/;
const WRITE_SENDERS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot change senders. Use a key with the domains:write scope.",
};
const SENDER_NOT_FOUND: ApiError = {
  code: "sender_not_found",
  message: "No sender with this ID. Check the ID and try again.",
  field: "id",
};
const WRITE_LISTS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot change lists. Use a key with the lists:write scope.",
};
const READ_LISTS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot read lists. Use a key with the lists:read scope.",
};
const LIST_NOT_FOUND: ApiError = {
  code: "list_not_found",
  message: "No list with this ID. Check the ID and try again.",
  field: "id",
};
const WRITE_KEYS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot change API keys. Use a key with the keys:write scope.",
};
const SEND_EMAILS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot send email. Use a key with the emails:send scope.",
};
const KEY_NOT_FOUND: ApiError = {
  code: "key_not_found",
  message: "No API key with this ID. Check the ID and try again.",
  field: "id",
};
const WRITE_DOMAINS_SCOPE: ApiError = {
  code: "missing_scope",
  message: "This API key cannot change domains. Use a key with the domains:write scope.",
};
const DOMAIN_NOT_FOUND: ApiError = {
  code: "domain_not_found",
  message: "No domain with this ID. Check the ID and try again.",
  field: "id",
};
export const IDEMPOTENCY_KEY = /^[\x21-\x7E]{1,255}$/;
// For a batch the key is made longer by ":" and the position of the email (at most 3 characters),
// so it is shorter, to stay inside the 255 characters of one email's key (D-119).
const BATCH_KEY_MAX_LENGTH = 250;
// What a batch says about one email (D-119): it is queued, or it has an error. An email that was
// saved but could not be queued has both its ID and an error.
type BatchResult =
  | { index: number; id: string; status: "queued"; duplicate: boolean }
  | { index: number; id?: string; error: ApiError };
const BEARER = /^Bearer ([^\s]+)$/i;

// The details that a body has, and no others. With `exactOptionalPropertyTypes`, a field that is
// left out must not be passed as `undefined`.
function detailsOf(body: {
  firstName?: string | null | undefined;
  lastName?: string | null | undefined;
  attributes?: Record<string, string | null> | undefined;
}) {
  return {
    ...(body.firstName === undefined ? {} : { firstName: body.firstName }),
    ...(body.lastName === undefined ? {} : { lastName: body.lastName }),
    ...(body.attributes === undefined ? {} : { attributes: body.attributes }),
  };
}

type ReadResult = { ok: true; text: string } | { ok: false };

// Reads the body, and stops as soon as it passes the limit. A body that lies about its size is
// stopped too, because the bytes are counted as they arrive.
async function readLimitedText(request: Request, limit: number): Promise<ReadResult> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) return { ok: false };
  if (request.body === null) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return { ok: false };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

const invalidRequest = (message: string, field?: string): ApiError => ({
  code: "invalid_request",
  message,
  field,
});

type BodyResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

// Reads a JSON body with a size limit, and checks it against a schema. The first problem is
// named, with its field.
async function readJsonBody<T>(
  request: Request,
  limit: number,
  schema: z.ZodType<T>,
  tooLarge: string,
): Promise<BodyResult<T>> {
  const read = await readLimitedText(request, limit);
  if (!read.ok) return { ok: false, error: { code: "request_too_large", message: tooLarge } };
  let json: unknown;
  try {
    json = JSON.parse(read.text);
  } catch {
    return {
      ok: false,
      error: invalidRequest("The request body is not valid JSON. Fix it and try again."),
    };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  const field =
    issue?.code === "unrecognized_keys"
      ? String(issue.keys[0] ?? "")
      : (issue?.path ?? []).join(".");
  return {
    ok: false,
    error:
      field === ""
        ? invalidRequest("The request body must be a JSON object. Fix it and try again.")
        : invalidRequest(
            `The field ${field} is not valid: ${issue?.message ?? "wrong value"}. Fix it and try again.`,
            field,
          ),
  };
}

// Reads the query of a GET route and checks it against a schema. A name that comes twice is
// refused, because a program that reads only the first or the last would not agree with one that
// reads the other. The first problem is named, with its field.
function readQuery<T>(params: URLSearchParams, schema: z.ZodType<T>): BodyResult<T> {
  const found: Record<string, string> = {};
  for (const [name, value] of params) {
    if (Object.hasOwn(found, name)) {
      return {
        ok: false,
        error: invalidRequest(
          `The query field ${name} is given more than once. Send it once and try again.`,
          name,
        ),
      };
    }
    found[name] = value;
  }
  const parsed = schema.safeParse(found);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  const field =
    issue?.code === "unrecognized_keys"
      ? String(issue.keys[0] ?? "")
      : (issue?.path ?? []).join(".");
  return {
    ok: false,
    error: invalidRequest(
      `The query field ${field} is not valid: ${issue?.message ?? "wrong value"}. Fix it and try again.`,
      field,
    ),
  };
}

export function createApp(deps: AppDeps) {
  const app = new Hono();

  const reply = (
    c: { json: (body: unknown, status: number) => Response },
    error: ApiError,
  ): Response => c.json(errorBody(error), statusFor(error.code));

  // Answers are private and never cached.
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.post("/v1/emails", async (c) => {
    // 1. Who is calling. This comes first, so a caller we do not know costs us no body read.
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);

    // 2. The body, with a size limit.
    const read = await readLimitedText(c.req.raw, deps.maxRequestBytes);
    if (!read.ok) {
      return reply(c, {
        code: "request_too_large",
        message: "The request body is too big. Send a smaller email.",
      });
    }
    let json: unknown;
    try {
      json = JSON.parse(read.text);
    } catch {
      return reply(c, invalidRequest("The request body is not valid JSON. Fix it and try again."));
    }
    const parsed = sendEmailSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field =
        issue?.code === "unrecognized_keys"
          ? String(issue.keys[0] ?? "")
          : (issue?.path ?? []).join(".");
      return reply(
        c,
        field === ""
          ? invalidRequest("The request body must be a JSON object. Fix it and try again.")
          : invalidRequest(
              `The field ${field} is not valid: ${issue?.message ?? "wrong value"}. Fix it and try again.`,
              field,
            ),
      );
    }
    const idempotencyKey = c.req.header("idempotency-key");
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return reply(
        c,
        invalidRequest(
          "The Idempotency-Key must be 1 to 255 visible characters, with no spaces.",
          "Idempotency-Key",
        ),
      );
    }

    // 3. Save. Core checks the scope, the account, the addresses and the safeguards.
    const saved = await deps.send(auth.caller, {
      ...parsed.data,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
    if (!saved.ok) return reply(c, saved.error);

    // 4. Queue, then answer. Never wait on SES. A repeat of the same request queues again on
    // purpose: the first try may have saved the email and then failed to queue it. The queue job
    // is safe to run twice.
    try {
      await deps.enqueue({ accountId: auth.caller.accountId, messageId: saved.messageId });
    } catch {
      return reply(c, {
        code: "queue_unavailable",
        message:
          "We saved your email but could not queue it. Send the same request again, with the same Idempotency-Key header.",
      });
    }
    return c.json({ id: saved.messageId, status: "queued", duplicate: saved.duplicate }, 202);
  });

  // Adds a contact, or finds the one we have (D-056). Safe to repeat, so it does not need an
  // Idempotency-Key and does not read one.
  app.post("/v1/contacts", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);

    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      upsertContactSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);

    // Core checks the scopes, the address, the note and the suppression list.
    const saved = await deps.upsertContact(auth.caller, {
      email: body.data.email,
      ...(body.data.subscribe === undefined ? {} : { subscribe: body.data.subscribe }),
      ...(body.data.consentNote === undefined ? {} : { consentNote: body.data.consentNote }),
      ...detailsOf(body.data),
    });
    if (!saved.ok) return reply(c, saved.error);
    return c.json({ ...saved.contact, created: saved.created }, saved.created ? 201 : 200);
  });

  // Imports many contacts at once (D-102). Up to 1,000 run at once. A bigger import needs a person
  // to approve it first (D-098): the first call saves the request and answers 202, and imports
  // nothing. After a person approved it, the same call (same addresses, same options) imports.
  // Safe to repeat, so it does not read an Idempotency-Key.
  app.post("/v1/contacts/import", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("contacts:write")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot write contacts. Use a key with the contacts:write scope.",
      });
    }
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      importContactsSchema,
      "The request body is too big. Send a smaller request, or split the list into more than one import.",
    );
    if (!body.ok) return reply(c, body.error);
    const done = await deps.importContacts(auth.caller, {
      contacts: body.data.contacts.map((row) => ({ email: row.email, ...detailsOf(row) })),
      ...(body.data.listId === undefined ? {} : { listId: body.data.listId }),
      ...(body.data.subscribe === undefined ? {} : { subscribe: body.data.subscribe }),
      ...(body.data.consentNote === undefined ? {} : { consentNote: body.data.consentNote }),
    });
    if (!done.ok) return reply(c, done.error);
    if (done.outcome === "approval_pending") {
      return c.json(
        {
          status: "approval_pending",
          total: done.total,
          approval: { id: done.approvalId, status: "pending" },
        },
        202,
      );
    }
    return c.json(
      {
        status: "imported",
        total: done.total,
        created: done.created,
        existing: done.existing,
        subscribed: done.subscribed,
        skippedSuppressed: done.skippedSuppressed,
        addedToList: done.addedToList,
      },
      200,
    );
  });

  // Who is calling, for a route that reads or changes things for a key. The same checks as the send
  // route, in the same order.
  //
  // A signed-in person may also call these routes (D-141, D-146). A call with the sign-in cookie
  // and no Authorization header gets a caller with the scopes of the role: the read scopes for a
  // GET on a route that `isPersonReadable` allows, and the read and write scopes for a call that
  // changes something, which also needs a trusted `Origin`. A key in the header always wins: the
  // cookie is then not looked at. The approval gate is in core, so a scope never skips it.
  const callerOf = async (c: Context) => {
    const header = c.req.header("authorization");
    const secret = BEARER.exec(header ?? "")?.[1];
    if (secret !== undefined) return deps.authenticate(secret);
    const pattern = routePath(c).replace(/:(\w+)/g, "{$1}");
    if (header === undefined && c.req.header("cookie") !== undefined) {
      const reads = isPersonReadable(c.req.method, pattern);
      if (reads || isPersonWritable(c.req.method)) {
        // `authenticatePerson` also checks the `Origin` header when the call changes something.
        const who = await deps.authenticatePerson(c.req.raw);
        if (!who.ok) return { ok: false as const, error: who.error };
        // A read gets the read scopes only. A change gets the scopes of the role (D-146).
        return {
          ok: true as const,
          caller: reads ? readerFor(who.person) : writerFor(who.person),
        };
      }
    }
    return {
      ok: false as const,
      error: {
        code: "invalid_key" as const,
        message: "Send your API key in the Authorization header, as: Bearer <key>.",
        field: "Authorization",
      },
    };
  };

  // Sends up to MAX_BATCH_EMAILS transactional emails in one call (D-119). Each email is the same
  // as in POST /v1/emails and gets its own answer, in the order they were sent. One email that is
  // refused (a suppressed address, a bad sender) never holds up the others: transactional mail is
  // never held (CLAUDE.md, rule 3). Every email is checked before the first is saved, so a typo
  // in the last one saves nothing. An Idempotency-Key makes the whole batch safe to repeat: the
  // email at position N uses the key "<key>:N", so a repeat gives the same emails.
  app.post("/v1/emails/batch", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("emails:send")) return reply(c, SEND_EMAILS_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      sendBatchSchema,
      "The request body is too big. Send fewer emails in one batch.",
    );
    if (!body.ok) return reply(c, body.error);
    // Every email is checked before the first is saved. The first problem is named with the
    // position of its email, such as `emails.3.to`.
    const emails: z.infer<typeof sendEmailSchema>[] = [];
    for (const [index, item] of body.data.emails.entries()) {
      const parsed = sendEmailSchema.safeParse(item);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const name =
          issue?.code === "unrecognized_keys"
            ? String(issue.keys[0] ?? "")
            : (issue?.path ?? []).join(".");
        const field = name === "" ? `emails.${index}` : `emails.${index}.${name}`;
        return reply(
          c,
          invalidRequest(
            `The field ${field} is not valid: ${issue?.message ?? "wrong value"}. Fix it and try again.`,
            field,
          ),
        );
      }
      emails.push(parsed.data);
    }
    const idempotencyKey = c.req.header("idempotency-key");
    if (
      idempotencyKey !== undefined &&
      (!IDEMPOTENCY_KEY.test(idempotencyKey) || idempotencyKey.length > BATCH_KEY_MAX_LENGTH)
    ) {
      return reply(
        c,
        invalidRequest(
          `For a batch, the Idempotency-Key must be 1 to ${BATCH_KEY_MAX_LENGTH} visible characters, with no spaces.`,
          "Idempotency-Key",
        ),
      );
    }

    const results: BatchResult[] = [];
    for (const [index, email] of emails.entries()) {
      results.push(await sendBatchEmail(auth.caller, index, email, idempotencyKey));
    }
    const queued = results.filter((result) => "status" in result).length;
    return c.json({ results, queued, failed: results.length - queued }, 202);
  });

  app.all("/v1/emails/batch", (c) => {
    c.header("Allow", "POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use POST for this route.",
    });
  });

  // One email of a batch (D-119): save it, queue it and say what happened. It never throws, so one
  // email that fails cannot hide the answers of the others.
  const sendBatchEmail = async (
    caller: KeyCaller,
    index: number,
    email: z.infer<typeof sendEmailSchema>,
    key: string | undefined,
  ): Promise<BatchResult> => {
    try {
      const saved = await deps.send(caller, {
        ...email,
        ...(key === undefined ? {} : { idempotencyKey: `${key}:${index}` }),
      });
      if (!saved.ok) return { index, error: saved.error };
      try {
        await deps.enqueue({ accountId: caller.accountId, messageId: saved.messageId });
      } catch {
        return {
          index,
          id: saved.messageId,
          error: {
            code: "queue_unavailable",
            message:
              "We saved this email but could not queue it. Send the batch again with the same Idempotency-Key.",
          },
        };
      }
      return { index, id: saved.messageId, status: "queued", duplicate: saved.duplicate };
    } catch {
      return {
        index,
        error: {
          code: "internal_error",
          message:
            "Something went wrong on our side. Send the batch again with the same Idempotency-Key.",
        },
      };
    }
  };

  // Lists the account's emails, newest first, one page at a time (D-058).
  app.get("/v1/emails", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query, so a key that may not read learns nothing from the
    // way we check a query. Core checks the scope again. A door cannot skip it.
    if (!auth.caller.scopes.includes("emails:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listEmailsQuery);
    if (!query.ok) return reply(c, query.error);
    const {
      limit,
      cursor,
      status,
      stream,
      failureCode,
      contactId,
      domainId,
      broadcastId,
      tag,
      since,
      until,
    } = query.data;
    const page = await deps.list(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(status === undefined ? {} : { status }),
      ...(stream === undefined ? {} : { stream }),
      ...(failureCode === undefined ? {} : { failureCode }),
      ...(contactId === undefined ? {} : { contactId }),
      ...(domainId === undefined ? {} : { domainId }),
      ...(broadcastId === undefined ? {} : { broadcastId }),
      ...(tag === undefined ? {} : { tag }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.messages, nextCursor: page.nextCursor }, 200);
  });

  app.get("/v1/emails/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    const id = c.req.param("id");
    const notFound: ApiError = {
      code: "message_not_found",
      message: "No email with this ID. Check the ID and try again.",
      field: "id",
    };
    // The scope is checked before the ID, so a key that may not read learns nothing about IDs.
    // Core checks the scope again. A door cannot skip it.
    if (!MESSAGE_ID.test(id)) {
      return auth.caller.scopes.includes("emails:read")
        ? reply(c, notFound)
        : reply(c, {
            code: "missing_scope",
            message: "This API key cannot read emails. Use a key with the emails:read scope.",
          });
    }
    const found = await deps.get(auth.caller, { messageId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.message, 200);
  });

  app.all("/v1/emails/:id", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  // Lists the account's contacts, newest first, one page at a time (D-059).
  app.get("/v1/contacts", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("contacts:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listContactsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, subscriptionStatus, listId, segmentId, blocked, since, until } =
      query.data;
    const page = await deps.listContacts(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(subscriptionStatus === undefined ? {} : { subscriptionStatus }),
      ...(listId === undefined ? {} : { listId }),
      ...(segmentId === undefined ? {} : { segmentId }),
      ...(blocked === undefined ? {} : { blocked: blocked === "true" }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.contacts, nextCursor: page.nextCursor }, 200);
  });

  // Lists the lists that one contact is on (D-116). It shows list names and counts, no address.
  app.get("/v1/contacts/:id/lists", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("contacts:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
      });
    }
    if (!auth.caller.scopes.includes("lists:read")) return reply(c, READ_LISTS_SCOPE);
    const id = c.req.param("id");
    if (!CONTACT_ID.test(id)) {
      return reply(c, {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listContactListsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor } = query.data;
    const page = await deps.listContactLists(auth.caller, {
      contactId: id,
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.lists, nextCursor: page.nextCursor }, 200);
  });

  // Reads one contact by its ID (D-059). Only GET is on this path for now. Another method gets
  // the same "no such route" answer as before, because the next pieces (change, delete) will take
  // this path and need no 405 now.
  app.get("/v1/contacts/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("contacts:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a contact that does not exist,
    // without a database call.
    if (!CONTACT_ID.test(id)) {
      return reply(c, {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getContact(auth.caller, { contactId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.contact, 200);
  });

  // Changes the first name, the last name or the fields of one contact (D-124). Safe to repeat.
  app.patch("/v1/contacts/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("contacts:write")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot write contacts. Use a key with the contacts:write scope.",
      });
    }
    const id = c.req.param("id");
    if (!CONTACT_ID.test(id)) {
      return reply(c, {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      changeContactSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const changed = await deps.changeContactDetails(auth.caller, {
      contactId: id,
      ...detailsOf(body.data),
    });
    if (!changed.ok) return reply(c, changed.error);
    return c.json({ ...changed.contact, changed: changed.changed }, 200);
  });

  // Lists the consent records of one contact, newest first, one page at a time (D-068).
  // Deletes a contact (D-102). A person has to approve first (D-098). The first call saves the
  // request and answers 202 with the approval ID, and deletes nothing. After a person approved it,
  // the same call deletes the contact and answers 200. A contact that has emails or a stored
  // opt-in is kept. This route cannot approve anything.
  app.delete("/v1/contacts/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("contacts:delete")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot delete contacts. Use a key with the contacts:delete scope.",
      });
    }
    const id = c.req.param("id");
    if (!CONTACT_ID.test(id)) {
      return reply(c, {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const removed = await deps.deleteContact(auth.caller, { contactId: id });
    if (!removed.ok) return reply(c, removed.error);
    if (removed.outcome === "approval_pending") {
      return c.json({ id, approval: { id: removed.approvalId, status: "pending" } }, 202);
    }
    return c.json({ id, deleted: true }, 200);
  });

  // Merges one contact into another (D-133). A person approves it first.
  app.post("/v1/contacts/:id/merge", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    for (const scope of ["contacts:write", "contacts:delete"] as const) {
      if (!auth.caller.scopes.includes(scope)) {
        return reply(c, {
          code: "missing_scope",
          message: `This API key cannot merge contacts. Use a key with the ${scope} scope.`,
        });
      }
    }
    const id = c.req.param("id");
    if (!CONTACT_ID.test(id)) {
      return reply(c, {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      mergeContactsSchema,
      "The request body is too big. Send only the ID of the contact to keep.",
    );
    if (!body.ok) return reply(c, body.error);
    const merged = await deps.mergeContacts(auth.caller, { contactId: id, intoId: body.data.into });
    if (!merged.ok) return reply(c, merged.error);
    if (merged.outcome === "approval_pending") {
      return c.json(
        { id, into: merged.intoId, approval: { id: merged.approvalId, status: "pending" } },
        202,
      );
    }
    return c.json(
      {
        id,
        into: merged.intoId,
        merged: true,
        listsMoved: merged.listsMoved,
        detailsFilled: merged.detailsFilled,
      },
      200,
    );
  });

  app.all("/v1/contacts/:id/merge", (c) => {
    c.header("Allow", "POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use POST for this route.",
    });
  });

  app.get("/v1/contacts/:id/consents", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the ID and the query. Core checks it again.
    if (!auth.caller.scopes.includes("contacts:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a contact that does not exist,
    // without a database call.
    if (!CONTACT_ID.test(id)) {
      return reply(c, {
        code: "contact_not_found",
        message: "No contact with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listConsentsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, source, since, until } = query.data;
    const page = await deps.listConsents(auth.caller, {
      contactId: id,
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(source === undefined ? {} : { source }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.consents, nextCursor: page.nextCursor }, 200);
  });

  app.all("/v1/contacts/:id/consents", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/contacts", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET to list contacts, or POST to add one.",
    });
  });

  // Searches the email events of the account, newest first, one page at a time (D-060).
  app.get("/v1/events", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("emails:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, searchEventsQuery);
    if (!query.ok) return reply(c, query.error);
    const {
      limit,
      cursor,
      type,
      likelyMachine,
      messageId,
      contactId,
      domainId,
      stream,
      broadcastId,
      since,
      until,
    } = query.data;
    const page = await deps.searchEvents(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(type === undefined ? {} : { type }),
      ...(likelyMachine === undefined ? {} : { likelyMachine: likelyMachine === "true" }),
      ...(messageId === undefined ? {} : { messageId }),
      ...(contactId === undefined ? {} : { contactId }),
      ...(domainId === undefined ? {} : { domainId }),
      ...(stream === undefined ? {} : { stream }),
      ...(broadcastId === undefined ? {} : { broadcastId }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.events, nextCursor: page.nextCursor }, 200);
  });

  // Reads one email event by its ID (D-074). Only GET is on this path. Another method gets the "no
  // such route" answer.
  app.get("/v1/events/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("emails:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as an event that does not exist,
    // without a database call.
    if (!EVENT_ID.test(id)) {
      return reply(c, {
        code: "event_not_found",
        message: "No event with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getEvent(auth.caller, { eventId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.event, 200);
  });

  // Lists the account's sending domains, newest first, one page at a time (D-061).
  app.get("/v1/domains", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("domains:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read domains. Use a key with the domains:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listDomainsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, status, since, until } = query.data;
    const page = await deps.listDomains(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(status === undefined ? {} : { status }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.domains, nextCursor: page.nextCursor }, 200);
  });

  // Adds a sending domain (D-099). It starts as `pending` and sends nothing until its DNS records
  // are in place and a check passed. Safe to repeat: the same name gives the same domain, so it
  // does not read an Idempotency-Key. Core checks the scope, the name and the free-mailbox list.
  app.post("/v1/domains", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:write")) return reply(c, WRITE_DOMAINS_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      addDomainSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const added = await deps.addDomain(auth.caller, { name: body.data.name });
    if (!added.ok) return reply(c, added.error);
    return c.json(
      { ...added.domain, dnsRecords: added.dnsRecords, created: added.created },
      added.created ? 201 : 200,
    );
  });

  // Reads one sending domain by its ID (D-061). The other methods of this path are below.
  app.get("/v1/domains/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read domains. Use a key with the domains:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a domain that does not exist,
    // without a database call.
    if (!DOMAIN_ID.test(id)) {
      return reply(c, {
        code: "domain_not_found",
        message: "No domain with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getDomain(auth.caller, { domainId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.domain, 200);
  });

  // Asks SES where the DNS check of a domain stands, and saves the answer (D-099). Safe to repeat.
  app.post("/v1/domains/:id/verify", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:write")) return reply(c, WRITE_DOMAINS_SCOPE);
    const id = c.req.param("id");
    if (!DOMAIN_ID.test(id)) return reply(c, DOMAIN_NOT_FOUND);
    const checked = await deps.verifyDomain(auth.caller, { domainId: id });
    if (!checked.ok) return reply(c, checked.error);
    return c.json(
      { ...checked.domain, dnsRecords: checked.dnsRecords, changed: checked.changed },
      200,
    );
  });

  // The DNS records that the owner of a domain adds (D-099).
  app.get("/v1/domains/:id/dns-records", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read domains. Use a key with the domains:read scope.",
      });
    }
    const id = c.req.param("id");
    if (!DOMAIN_ID.test(id)) return reply(c, DOMAIN_NOT_FOUND);
    const found = await deps.getDomainRecords(auth.caller, { domainId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json({ domain: found.domain, dnsRecords: found.dnsRecords }, 200);
  });

  // Removes a sending domain (D-099). A person has to approve first (D-098). The first call saves
  // the request and answers 202 with the approval ID, and removes nothing. After a person approved
  // it, the same call removes the domain and answers 200. This route cannot approve anything.
  app.delete("/v1/domains/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:write")) return reply(c, WRITE_DOMAINS_SCOPE);
    const id = c.req.param("id");
    if (!DOMAIN_ID.test(id)) return reply(c, DOMAIN_NOT_FOUND);
    const removed = await deps.removeDomain(auth.caller, { domainId: id });
    if (!removed.ok) return reply(c, removed.error);
    if (removed.outcome === "approval_pending") {
      return c.json(
        { ...removed.domain, approval: { id: removed.approvalId, status: "pending" } },
        202,
      );
    }
    return c.json({ ...removed.domain, changed: removed.changed }, 200);
  });

  // Counts the emails and the SES events of the account in a time (D-062).
  app.get("/v1/stats", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("emails:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, getStatsQuery);
    if (!query.ok) return reply(c, query.error);
    const result = await deps.getStats(auth.caller, {
      since: new Date(query.data.since),
      until: new Date(query.data.until),
      ...(query.data.domainId === undefined ? {} : { domainId: query.data.domainId }),
      ...(query.data.stream === undefined ? {} : { stream: query.data.stream }),
      ...(query.data.contactId === undefined ? {} : { contactId: query.data.contactId }),
      ...(query.data.broadcastId === undefined ? {} : { broadcastId: query.data.broadcastId }),
      ...(query.data.interval === undefined ? {} : { interval: query.data.interval }),
      ...(query.data.groupBy === undefined ? {} : { groupBy: query.data.groupBy }),
      ...(query.data.include === undefined ? {} : { include: query.data.include }),
    });
    if (!result.ok) return reply(c, result.error);
    return c.json(result.stats, 200);
  });

  // Who is signed in (D-139). It is for a person with the cookie of a sign-in. A key gets
  // `not_signed_in`: a key asks `GET /v1/account` instead. It reads and changes nothing.
  app.get("/v1/me", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const query = readQuery(new URL(c.req.url).searchParams, getAccountQuery);
    if (!query.ok) return reply(c, query.error);
    const accounts = await deps.listMyAccounts(who.person.userId);
    return c.json(
      {
        userId: who.person.userId,
        accountId: who.person.accountId,
        role: who.person.role,
        name: who.user.name,
        email: who.user.email,
        accounts,
      },
      200,
    );
  });

  // Three reads about the account of the key (D-128). Each needs `account:read`, checked before the
  // query is read. None changes anything or writes to the activity log.
  app.get("/v1/account", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("account:read")) return reply(c, READ_ACCOUNT_SCOPE);
    const query = readQuery(new URL(c.req.url).searchParams, getAccountQuery);
    if (!query.ok) return reply(c, query.error);
    const result = await deps.getAccount(auth.caller);
    if (!result.ok) return reply(c, result.error);
    return c.json(result.account, 200);
  });

  app.get("/v1/account/limits", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("account:read")) return reply(c, READ_ACCOUNT_SCOPE);
    const query = readQuery(new URL(c.req.url).searchParams, getAccountQuery);
    if (!query.ok) return reply(c, query.error);
    const result = await deps.getLimits(auth.caller);
    if (!result.ok) return reply(c, result.error);
    return c.json(result.limits, 200);
  });

  app.get("/v1/account/sending", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("account:read")) return reply(c, READ_ACCOUNT_SCOPE);
    const query = readQuery(new URL(c.req.url).searchParams, getAccountQuery);
    if (!query.ok) return reply(c, query.error);
    const result = await deps.getSending(auth.caller);
    if (!result.ok) return reply(c, result.error);
    return c.json(result.sending, 200);
  });

  // Counts the active contacts and the emails of the account in a calendar month (D-104).
  app.get("/v1/usage", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("usage:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read usage. Use a key with the usage:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, getUsageQuery);
    if (!query.ok) return reply(c, query.error);
    const month = query.data.month ?? (deps.now?.() ?? new Date()).toISOString().slice(0, 7);
    const result = await deps.getUsage(auth.caller, { month });
    if (!result.ok) return reply(c, result.error);
    return c.json(result.usage, 200);
  });

  // Lists the suppressed addresses of the account, newest first, one page at a time (D-063).
  app.get("/v1/suppressions", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("contacts:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read suppressions. Use a key with the contacts:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listSuppressionsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, reason, scope, since, until } = query.data;
    const page = await deps.listSuppressions(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(reason === undefined ? {} : { reason }),
      ...(scope === undefined ? {} : { scope }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.suppressions, nextCursor: page.nextCursor }, 200);
  });

  // Says which streams of the account are paused, and why (D-064). It takes no query.
  app.get("/v1/streams", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("emails:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, getStreamsQuery);
    if (!query.ok) return reply(c, query.error);
    const result = await deps.getStreams(auth.caller);
    if (!result.ok) return reply(c, result.error);
    return c.json({ data: result.streams }, 200);
  });

  // Lists the sender identities of the account, newest first, one page at a time (D-065).
  app.get("/v1/senders", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("domains:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read domains. Use a key with the domains:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listSendersQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, domainId, since, until } = query.data;
    const page = await deps.listSenders(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(domainId === undefined ? {} : { domainId }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.senders, nextCursor: page.nextCursor }, 200);
  });

  // Reads the activity log of the account, newest first, one page at a time (D-066).
  app.get("/v1/activity", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("activity:read")) {
      return reply(c, {
        code: "missing_scope",
        message:
          "This API key cannot read the activity log. Use a key with the activity:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, readActivityQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, actorType, actorId, action, targetType, targetId, since, until } =
      query.data;
    const page = await deps.readActivity(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(actorType === undefined ? {} : { actorType }),
      ...(actorId === undefined ? {} : { actorId }),
      ...(action === undefined ? {} : { action }),
      ...(targetType === undefined ? {} : { targetType }),
      ...(targetId === undefined ? {} : { targetId }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.entries, nextCursor: page.nextCursor }, 200);
  });

  // Reads one entry of the activity log by its ID (D-073). Only GET is on this path. Another method
  // gets the "no such route" answer.
  app.get("/v1/activity/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("activity:read")) {
      return reply(c, {
        code: "missing_scope",
        message:
          "This API key cannot read the activity log. Use a key with the activity:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as an entry that does not exist,
    // without a database call.
    if (!ACTIVITY_ID.test(id)) {
      return reply(c, {
        code: "activity_not_found",
        message: "No activity entry with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getActivityEntry(auth.caller, { entryId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.entry, 200);
  });

  // Lists the API keys of the account, without their secrets, newest first, one page at a time
  // (D-067).
  app.get("/v1/keys", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("keys:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read API keys. Use a key with the keys:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listKeysQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, status, since, until } = query.data;
    const page = await deps.listKeys(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(status === undefined ? {} : { status }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.keys, nextCursor: page.nextCursor }, 200);
  });

  // Reads one API key by its ID (D-072). Only GET is on this path for now. Another method gets the
  // "no such route" answer, because the next pieces (make, revoke) will take it.
  app.get("/v1/keys/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("keys:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read API keys. Use a key with the keys:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a key that does not exist, without
    // a database call.
    if (!KEY_ID.test(id)) {
      return reply(c, {
        code: "key_not_found",
        message: "No API key with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getKey(auth.caller, { keyId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.key, 200);
  });

  // Makes an API key (D-100). The secret is in this answer and nowhere else, so it is shown once.
  // A secret cannot be saved to be given again. So a repeat with the same Idempotency-Key (D-155)
  // makes no second key: it gets `409 key_already_created`, with the ID of the first key. Core
  // checks the scope, and that the new key is not stronger than the caller.
  app.post("/v1/keys", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("keys:write")) return reply(c, WRITE_KEYS_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      createKeySchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const idempotencyKey = c.req.header("idempotency-key");
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return reply(
        c,
        invalidRequest(
          "The Idempotency-Key must be 1 to 255 visible characters, with no spaces.",
          "Idempotency-Key",
        ),
      );
    }
    const made = await deps.createKey(auth.caller, {
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      name: body.data.name,
      scopes: body.data.scopes,
      ...(body.data.approvalMode === undefined ? {} : { approvalMode: body.data.approvalMode }),
      ...(body.data.dailyWriteLimit === undefined
        ? {}
        : { dailyWriteLimit: body.data.dailyWriteLimit }),
      ...(body.data.expiresAt === undefined ? {} : { expiresAt: new Date(body.data.expiresAt) }),
    });
    if (!made.ok) return reply(c, made.error);
    return c.json(made.key, 201);
  });

  // Renames a key, or sets an earlier time for it to stop (D-118). It can only make a key safer:
  // the stop time can move closer, never later. Safe to repeat.
  app.patch("/v1/keys/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("keys:write")) return reply(c, WRITE_KEYS_SCOPE);
    const id = c.req.param("id");
    if (!KEY_ID.test(id)) return reply(c, KEY_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      changeKeySchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const changed = await deps.changeKey(auth.caller, {
      keyId: id,
      ...(body.data.name === undefined ? {} : { name: body.data.name }),
      ...(body.data.expiresAt === undefined ? {} : { expiresAt: new Date(body.data.expiresAt) }),
    });
    if (!changed.ok) return reply(c, changed.error);
    return c.json({ ...changed.key, changed: changed.changed }, 200);
  });

  // Revokes a key for good (D-100). Safe to repeat.
  app.delete("/v1/keys/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("keys:write")) return reply(c, WRITE_KEYS_SCOPE);
    const id = c.req.param("id");
    if (!KEY_ID.test(id)) return reply(c, KEY_NOT_FOUND);
    const revoked = await deps.revokeKey(auth.caller, { keyId: id });
    if (!revoked.ok) return reply(c, revoked.error);
    return c.json({ ...revoked.key, changed: revoked.changed }, 200);
  });

  // The kill switch (D-100). Pauses a key at once. No route resumes it: only a person can. Safe to
  // repeat.
  app.post("/v1/keys/:id/pause", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("keys:write")) return reply(c, WRITE_KEYS_SCOPE);
    const id = c.req.param("id");
    if (!KEY_ID.test(id)) return reply(c, KEY_NOT_FOUND);
    const paused = await deps.pauseKey(auth.caller, { keyId: id });
    if (!paused.ok) return reply(c, paused.error);
    return c.json({ ...paused.key, changed: paused.changed }, 200);
  });

  // Swaps a key for a new one with the same name, scopes and controls (D-117). The secret of the
  // new key is in this answer and nowhere else. The old key stops at once, or at the time that was
  // given. Like the create route, it cannot be repeated safely, so it reads no Idempotency-Key.
  app.post("/v1/keys/:id/rotate", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("keys:write")) return reply(c, WRITE_KEYS_SCOPE);
    const id = c.req.param("id");
    if (!KEY_ID.test(id)) return reply(c, KEY_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      rotateKeySchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const rotated = await deps.rotateKey(auth.caller, {
      keyId: id,
      ...(body.data.oldKeyExpiresAt === undefined
        ? {}
        : { oldKeyExpiresAt: new Date(body.data.oldKeyExpiresAt) }),
    });
    if (!rotated.ok) return reply(c, rotated.error);
    return c.json(
      {
        key: rotated.key,
        replaced: {
          id: rotated.replaced.id,
          status: rotated.replaced.status,
          expiresAt: rotated.replaced.expiresAt,
        },
      },
      201,
    );
  });

  // Makes a broadcast draft (D-101). A draft sends nothing, so it needs no approval. Safe to repeat
  // with an Idempotency-Key: the same key gives the first draft.
  app.post("/v1/broadcasts", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:write")) return reply(c, WRITE_BROADCASTS_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      createBroadcastSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const idempotencyKey = c.req.header("idempotency-key");
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return reply(
        c,
        invalidRequest(
          "The Idempotency-Key must be 1 to 255 visible characters, with no spaces.",
          "Idempotency-Key",
        ),
      );
    }
    const made = await deps.createBroadcast(auth.caller, {
      name: body.data.name,
      senderId: body.data.senderId,
      ...(body.data.subject === undefined ? {} : { subject: body.data.subject }),
      ...(body.data.bodyText === undefined ? {} : { bodyText: body.data.bodyText }),
      ...(body.data.bodyHtml === undefined ? {} : { bodyHtml: body.data.bodyHtml }),
      ...(body.data.listId === undefined ? {} : { listId: body.data.listId }),
      ...(body.data.segmentId === undefined ? {} : { segmentId: body.data.segmentId }),
      ...(body.data.scheduledFor === undefined ? {} : { scheduledFor: body.data.scheduledFor }),
      ...(body.data.templateId === undefined ? {} : { templateId: body.data.templateId }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
    if (!made.ok) return reply(c, made.error);
    return c.json({ ...made.broadcast, created: made.created }, made.created ? 201 : 200);
  });

  // Lists the broadcasts of the account, newest first, one page at a time (D-101).
  app.get("/v1/broadcasts", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("broadcasts:read")) return reply(c, READ_BROADCASTS_SCOPE);
    const query = readQuery(new URL(c.req.url).searchParams, listBroadcastsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, status, senderId, listId, schedule, since, until } = query.data;
    const page = await deps.listBroadcasts(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(status === undefined ? {} : { status }),
      ...(senderId === undefined ? {} : { senderId }),
      ...(listId === undefined ? {} : { listId }),
      ...(schedule === undefined ? {} : { schedule }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.broadcasts, nextCursor: page.nextCursor }, 200);
  });

  // Reads one broadcast, with its words (D-101).
  app.get("/v1/broadcasts/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:read")) return reply(c, READ_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as one that does not exist, without a
    // database call.
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const found = await deps.getBroadcast(auth.caller, { broadcastId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.broadcast, 200);
  });

  // What happened to the emails of a broadcast (D-107): how many are in each state, and why the
  // failed ones failed. It reads only, so it needs the read scope and writes nothing.
  app.get("/v1/broadcasts/:id/results", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:read")) return reply(c, READ_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const found = await deps.getBroadcastResults(auth.caller, { broadcastId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.results, 200);
  });

  // Changes a draft (D-101). Only the fields that are sent change. A change makes a new revision.
  app.patch("/v1/broadcasts/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:write")) return reply(c, WRITE_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      updateBroadcastSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const changed = await deps.updateBroadcast(auth.caller, {
      broadcastId: id,
      ...(body.data.name === undefined ? {} : { name: body.data.name }),
      ...(body.data.senderId === undefined ? {} : { senderId: body.data.senderId }),
      ...(body.data.subject === undefined ? {} : { subject: body.data.subject }),
      ...(body.data.bodyText === undefined ? {} : { bodyText: body.data.bodyText }),
      ...(body.data.bodyHtml === undefined ? {} : { bodyHtml: body.data.bodyHtml }),
      ...(body.data.listId === undefined ? {} : { listId: body.data.listId }),
      ...(body.data.segmentId === undefined ? {} : { segmentId: body.data.segmentId }),
      ...(body.data.scheduledFor === undefined ? {} : { scheduledFor: body.data.scheduledFor }),
    });
    if (!changed.ok) return reply(c, changed.error);
    return c.json({ ...changed.broadcast, changed: changed.changed }, 200);
  });

  // Drops a draft (D-101). The row stays with the status `discarded`. Safe to repeat.
  app.delete("/v1/broadcasts/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:write")) return reply(c, WRITE_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const discarded = await deps.discardBroadcast(auth.caller, { broadcastId: id });
    if (!discarded.ok) return reply(c, discarded.error);
    return c.json({ ...discarded.broadcast, changed: discarded.changed }, 200);
  });

  // Pulls back an approved send time (D-130). It sends nothing and uses no approval: stopping is
  // the safe direction. The draft goes back to a draft that a person must approve again.
  app.delete("/v1/broadcasts/:id/schedule", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:write")) return reply(c, WRITE_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const pulled = await deps.pullBackSendTime(auth.caller, { broadcastId: id });
    if (!pulled.ok) return reply(c, pulled.error);
    return c.json({ ...pulled.broadcast, changed: pulled.changed }, 200);
  });

  // Asks a person to approve sending a draft (D-101, D-098). This route cannot send, and it cannot
  // approve: it saves a request for one revision and answers 202. No route sends a broadcast yet.
  app.post("/v1/broadcasts/:id/request-send", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:write")) return reply(c, WRITE_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const asked = await deps.requestBroadcastSend(auth.caller, { broadcastId: id });
    if (!asked.ok) return reply(c, asked.error);
    return c.json(
      {
        id: asked.broadcast.id,
        revision: asked.broadcast.revision,
        status: asked.broadcast.status,
        recipients: asked.recipients,
        approval: { id: asked.approvalId, status: asked.approvalStatus },
      },
      202,
    );
  });

  // Sends a draft that a person approved (D-105). The request names no body: the draft, its
  // revision and the approval decide. A key can only send what a person approved for exactly this
  // revision. The approval is used once, so a second call answers 409. The emails are saved first
  // and queued after. If the queue fails, the emails stay saved and `queued` is false (D-106).
  app.post("/v1/broadcasts/:id/send", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:send")) return reply(c, SEND_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const sent = await deps.sendBroadcast(auth.caller, { broadcastId: id });
    if (!sent.ok) return reply(c, sent.error);
    let queued = true;
    try {
      const accountId = auth.caller.accountId;
      await deps.enqueueMarketing(sent.messageIds.map((messageId) => ({ accountId, messageId })));
    } catch {
      queued = false;
      console.error(
        JSON.stringify({ event: "marketing_queue_failed", broadcastId: sent.broadcastId }),
      );
    }
    return c.json(
      {
        id: sent.broadcastId,
        revision: sent.revision,
        status: "sending",
        recipients: sent.recipients,
        skippedByCeiling: sent.skippedByCeiling,
        queued,
      },
      202,
    );
  });

  // Arms a draft that has a send time (D-127). The approval of a person is used here, as in a
  // send. Nothing is queued by this route: a timed job sends the draft when its time comes. Safe
  // to repeat: a draft that is armed already answers 200 and changes nothing.
  app.post("/v1/broadcasts/:id/schedule", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:send")) return reply(c, SEND_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const armed = await deps.scheduleBroadcast(auth.caller, { broadcastId: id });
    if (!armed.ok) return reply(c, armed.error);
    return c.json(
      {
        id: armed.broadcastId,
        revision: armed.revision,
        scheduledFor: armed.scheduledFor,
        changed: armed.changed,
      },
      armed.changed ? 202 : 200,
    );
  });

  // Stops a broadcast that is sending (D-115). Only the safe direction: nothing is sent, released
  // or approved by it, so it needs no person. Safe to repeat.
  app.post("/v1/broadcasts/:id/cancel", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:write")) return reply(c, WRITE_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const stopped = await deps.cancelBroadcast(auth.caller, { broadcastId: id });
    if (!stopped.ok) return reply(c, stopped.error);
    return c.json(
      {
        id: stopped.broadcastId,
        status: stopped.status,
        changed: stopped.changed,
        cancelledEmails: stopped.cancelledEmails,
      },
      200,
    );
  });

  // Copies a broadcast into a new draft (D-116). The copy needs its own approval to send. A repeat
  // with the same Idempotency-Key gives the first copy.
  app.post("/v1/broadcasts/:id/duplicate", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:write")) return reply(c, WRITE_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const idempotencyKey = c.req.header("idempotency-key");
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return reply(
        c,
        invalidRequest(
          "The Idempotency-Key must be 1 to 255 visible characters, with no spaces.",
          "Idempotency-Key",
        ),
      );
    }
    const made = await deps.duplicateBroadcast(auth.caller, {
      broadcastId: id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
    if (!made.ok) return reply(c, made.error);
    return c.json({ ...made.broadcast, created: made.created }, made.created ? 201 : 200);
  });

  // Shows how a broadcast will read (D-116). It only reads.
  app.get("/v1/broadcasts/:id/preview", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("broadcasts:read")) return reply(c, READ_BROADCASTS_SCOPE);
    const id = c.req.param("id");
    if (!BROADCAST_ID.test(id)) return reply(c, BROADCAST_NOT_FOUND);
    const shown = await deps.previewBroadcast(auth.caller, { broadcastId: id });
    if (!shown.ok) return reply(c, shown.error);
    return c.json(shown.preview, 200);
  });

  // Makes a list, or finds the one that has this name (D-103). Safe to repeat.
  app.post("/v1/lists", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("lists:write")) return reply(c, WRITE_LISTS_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      listNameSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const made = await deps.createList(auth.caller, { name: body.data.name });
    if (!made.ok) return reply(c, made.error);
    return c.json({ ...made.list, created: made.created }, made.created ? 201 : 200);
  });

  // Lists the lists of the account, newest first, one page at a time (D-103).
  app.get("/v1/lists", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("lists:read")) return reply(c, READ_LISTS_SCOPE);
    const query = readQuery(new URL(c.req.url).searchParams, listListsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, since, until } = query.data;
    const page = await deps.listLists(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.lists, nextCursor: page.nextCursor }, 200);
  });

  app.all("/v1/lists", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET or POST for this route.",
    });
  });

  // Reads one list (D-103).
  app.get("/v1/lists/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("lists:read")) return reply(c, READ_LISTS_SCOPE);
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as one that does not exist, without a
    // database call.
    if (!LIST_ID.test(id)) return reply(c, LIST_NOT_FOUND);
    const found = await deps.getList(auth.caller, { listId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.list, 200);
  });

  // Renames a list (D-103).
  app.patch("/v1/lists/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("lists:write")) return reply(c, WRITE_LISTS_SCOPE);
    const id = c.req.param("id");
    if (!LIST_ID.test(id)) return reply(c, LIST_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      listNameSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const renamed = await deps.renameList(auth.caller, { listId: id, name: body.data.name });
    if (!renamed.ok) return reply(c, renamed.error);
    return c.json({ ...renamed.list, changed: renamed.changed }, 200);
  });

  // Deletes a list (D-103). A person has to approve first (D-098). The first call saves the request
  // and answers 202 with the approval ID, and deletes nothing. After a person approved it, the same
  // call deletes the list and answers 200. The contacts stay. This route cannot approve anything.
  app.delete("/v1/lists/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("lists:write")) return reply(c, WRITE_LISTS_SCOPE);
    const id = c.req.param("id");
    if (!LIST_ID.test(id)) return reply(c, LIST_NOT_FOUND);
    const removed = await deps.deleteList(auth.caller, { listId: id });
    if (!removed.ok) return reply(c, removed.error);
    if (removed.outcome === "approval_pending") {
      return c.json({ id, approval: { id: removed.approvalId, status: "pending" } }, 202);
    }
    return c.json({ id, deleted: true }, 200);
  });

  // Puts contacts on a list, by contact ID (D-103). It adds no consent.
  app.post("/v1/lists/:id/contacts", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("lists:write")) return reply(c, WRITE_LISTS_SCOPE);
    const id = c.req.param("id");
    if (!LIST_ID.test(id)) return reply(c, LIST_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      addListContactsSchema,
      "The request body is too big. Send fewer contact IDs.",
    );
    if (!body.ok) return reply(c, body.error);
    const added = await deps.addListContacts(auth.caller, {
      listId: id,
      contactIds: body.data.contactIds,
    });
    if (!added.ok) return reply(c, added.error);
    return c.json({ added: added.added, existing: added.existing }, 200);
  });

  // Lists the contacts on one list, newest link first, one page at a time (D-103). It shows
  // addresses, so it needs the scope to read contacts as well.
  app.get("/v1/lists/:id/contacts", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("lists:read")) return reply(c, READ_LISTS_SCOPE);
    if (!auth.caller.scopes.includes("contacts:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read contacts. Use a key with the contacts:read scope.",
      });
    }
    const id = c.req.param("id");
    if (!LIST_ID.test(id)) return reply(c, LIST_NOT_FOUND);
    const query = readQuery(new URL(c.req.url).searchParams, listListContactsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor } = query.data;
    const page = await deps.listListContacts(auth.caller, {
      listId: id,
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.contacts, nextCursor: page.nextCursor }, 200);
  });

  // Takes one contact off a list (D-103). The contact stays. Safe to repeat.
  app.delete("/v1/lists/:id/contacts/:contactId", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("lists:write")) return reply(c, WRITE_LISTS_SCOPE);
    const id = c.req.param("id");
    if (!LIST_ID.test(id)) return reply(c, LIST_NOT_FOUND);
    const removed = await deps.removeListContact(auth.caller, {
      listId: id,
      contactId: c.req.param("contactId"),
    });
    if (!removed.ok) return reply(c, removed.error);
    return c.json({ removed: removed.removed }, 200);
  });

  // Lists the approval requests of the account, newest first, one page at a time (D-098). A key can
  // read requests. No route makes, approves or rejects one: only a person decides, and sign-in is
  // not built yet.
  app.get("/v1/approvals", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("approvals:read")) {
      return reply(c, {
        code: "missing_scope",
        message:
          "This API key cannot read approval requests. Use a key with the approvals:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listApprovalsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, status, kind, since, until } = query.data;
    const page = await deps.listApprovals(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(status === undefined ? {} : { status }),
      ...(kind === undefined ? {} : { kind }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.approvals, nextCursor: page.nextCursor }, 200);
  });

  // Reads one approval request by its ID (D-098). Only GET is on this path.
  app.get("/v1/approvals/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("approvals:read")) {
      return reply(c, {
        code: "missing_scope",
        message:
          "This API key cannot read approval requests. Use a key with the approvals:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a request that does not exist,
    // without a database call.
    if (!APPROVAL_ID.test(id)) {
      return reply(c, {
        code: "approval_not_found",
        message: "No approval request with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getApproval(auth.caller, { approvalId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.approval, 200);
  });

  // Lets the key that asked take its own request back (D-114). It cannot approve, reject or use
  // anything: it only ends a request that is waiting, or approved and not used.
  app.post("/v1/approvals/:id/withdraw", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("approvals:read")) {
      return reply(c, {
        code: "missing_scope",
        message:
          "This API key cannot withdraw approval requests. Use a key with the approvals:read scope.",
      });
    }
    const id = c.req.param("id");
    if (!APPROVAL_ID.test(id)) {
      return reply(c, {
        code: "approval_not_found",
        message: "No approval request of this key with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const ended = await deps.withdrawApproval(auth.caller, { approvalId: id });
    if (!ended.ok) return reply(c, ended.error);
    return c.json({ id, status: ended.status, changed: ended.changed }, 200);
  });

  app.all("/v1/approvals/:id/withdraw", (c) => {
    c.header("Allow", "POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use POST for this route.",
    });
  });

  app.all("/v1/approvals", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  // A person approves or rejects a request (D-140). A key never can: it has no cookie, so it gets
  // `not_signed_in`. Core checks the role (owner or admin) and the account. The two routes are one
  // handler with two decisions.
  const decideRoute = (decision: "approve" | "reject") => async (c: Context) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const id = c.req.param("id") ?? "";
    if (!APPROVAL_ID.test(id)) {
      return reply(c, {
        code: "approval_not_found",
        message: "No approval request with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      decideApprovalSchema,
      "The request body is too big. Send a shorter note.",
    );
    if (!body.ok) return reply(c, body.error);
    const input = {
      approvalId: id,
      ...(body.data.note === undefined ? {} : { note: body.data.note }),
    };
    const decided =
      decision === "approve"
        ? await deps.approveApproval(who.person, input)
        : await deps.rejectApproval(who.person, input);
    if (!decided.ok) return reply(c, decided.error);
    return c.json({ id, status: decided.status, changed: decided.changed }, 200);
  };
  app.post("/v1/approvals/:id/approve", decideRoute("approve"));
  app.post("/v1/approvals/:id/reject", decideRoute("reject"));

  for (const action of ["approve", "reject"]) {
    app.all(`/v1/approvals/:id/${action}`, (c) => {
      c.header("Allow", "POST");
      return reply(c, { code: "method_not_allowed", message: "Use POST for this route." });
    });
  }

  // A person lifts a stream pause by its ID (D-140). The stream sends again at once.
  app.post("/v1/streams/pauses/:id/lift", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const id = c.req.param("id");
    if (!PAUSE_ID.test(id)) {
      return reply(c, {
        code: "pause_not_found",
        message: "No pause with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const lifted = await deps.liftPause(who.person, { pauseId: id });
    if (!lifted.ok) return reply(c, lifted.error);
    return c.json({ ...lifted.pause, changed: lifted.changed }, 200);
  });

  app.all("/v1/streams/pauses/:id/lift", (c) => {
    c.header("Allow", "POST");
    return reply(c, { code: "method_not_allowed", message: "Use POST for this route." });
  });

  // The team routes (D-149). For a person with a sign-in cookie only: a key has no cookie, so it
  // gets `not_signed_in`. Core checks that the person is an owner or an admin.
  app.get("/v1/team/members", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const query = readQuery(new URL(c.req.url).searchParams, listTeamMembersQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor } = query.data;
    const page = await deps.listTeamMembers(who.person, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.members, nextCursor: page.nextCursor }, 200);
  });

  app.post("/v1/team/members/:id/role", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const id = c.req.param("id");
    if (!MEMBER_ID.test(id)) return reply(c, MEMBER_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      changeMemberRoleSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const changed = await deps.changeMemberRole(who.person, { memberId: id, role: body.data.role });
    if (!changed.ok) return reply(c, changed.error);
    return c.json({ id: changed.id, role: changed.role, changed: changed.changed }, 200);
  });

  app.delete("/v1/team/members/:id", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const id = c.req.param("id");
    if (!MEMBER_ID.test(id)) return reply(c, MEMBER_NOT_FOUND);
    const removed = await deps.removeMember(who.person, { memberId: id });
    if (!removed.ok) return reply(c, removed.error);
    return c.json({ id: removed.id, removed: true }, 200);
  });

  // The invite routes (D-153). For a person with a sign-in cookie only. Core checks that the
  // person is an owner or an admin. The answers never hold a token or a link.
  app.post("/v1/team/invites", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      createInviteSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const idempotencyKey = c.req.header("idempotency-key");
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return reply(
        c,
        invalidRequest(
          "The Idempotency-Key must be 1 to 255 visible characters, with no spaces.",
          "Idempotency-Key",
        ),
      );
    }
    const made = await deps.inviteMember(who.person, {
      email: body.data.email,
      role: body.data.role,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
    if (!made.ok) return reply(c, made.error);
    return c.json({ ...made.invite, created: !made.duplicate }, made.duplicate ? 200 : 201);
  });

  app.get("/v1/team/invites", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const query = readQuery(new URL(c.req.url).searchParams, listInvitesQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor } = query.data;
    const page = await deps.listInvites(who.person, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.invites, nextCursor: page.nextCursor }, 200);
  });

  app.delete("/v1/team/invites/:id", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const id = c.req.param("id");
    if (!INVITE_ID.test(id)) return reply(c, INVITE_NOT_FOUND);
    const revoked = await deps.revokeInvite(who.person, { inviteId: id });
    if (!revoked.ok) return reply(c, revoked.error);
    return c.json({ id: revoked.id, revoked: true, changed: revoked.changed }, 200);
  });

  // Any signed-in person may accept, whatever their role in their own account.
  app.post("/v1/invites/accept", async (c) => {
    const who = await deps.authenticatePerson(c.req.raw);
    if (!who.ok) return reply(c, who.error);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      acceptInviteSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const joined = await deps.acceptInvite(who.person, { token: body.data.token });
    if (!joined.ok) return reply(c, joined.error);
    return c.json({ accountId: joined.accountId, role: joined.role, joined: joined.joined }, 200);
  });

  app.all("/v1/team/invites", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, { code: "method_not_allowed", message: "Use GET or POST for this route." });
  });

  app.all("/v1/team/invites/:id", (c) => {
    c.header("Allow", "DELETE");
    return reply(c, { code: "method_not_allowed", message: "Use DELETE for this route." });
  });

  app.all("/v1/invites/accept", (c) => {
    c.header("Allow", "POST");
    return reply(c, { code: "method_not_allowed", message: "Use POST for this route." });
  });

  app.all("/v1/team/members", (c) => {
    c.header("Allow", "GET");
    return reply(c, { code: "method_not_allowed", message: "Use GET for this route." });
  });

  app.all("/v1/team/members/:id/role", (c) => {
    c.header("Allow", "POST");
    return reply(c, { code: "method_not_allowed", message: "Use POST for this route." });
  });

  app.all("/v1/team/members/:id", (c) => {
    c.header("Allow", "DELETE");
    return reply(c, { code: "method_not_allowed", message: "Use DELETE for this route." });
  });

  // Saves a template (D-125): a subject and words with placeholders. It sends nothing.
  app.post("/v1/templates", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("templates:write")) return reply(c, WRITE_TEMPLATES_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      createTemplateSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const idempotencyKey = c.req.header("idempotency-key");
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return reply(
        c,
        invalidRequest(
          "The Idempotency-Key must be 1 to 255 visible characters, with no spaces.",
          "Idempotency-Key",
        ),
      );
    }
    const made = await deps.createTemplate(auth.caller, {
      name: body.data.name,
      subject: body.data.subject,
      bodyText: body.data.bodyText,
      ...(body.data.bodyHtml === undefined ? {} : { bodyHtml: body.data.bodyHtml }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
    if (!made.ok) return reply(c, made.error);
    return c.json({ ...made.template, created: made.created }, made.created ? 201 : 200);
  });

  // Lists the templates of the account, newest first, one page at a time (D-125).
  app.get("/v1/templates", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("templates:read")) return reply(c, READ_TEMPLATES_SCOPE);
    const query = readQuery(new URL(c.req.url).searchParams, listTemplatesQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor } = query.data;
    const page = await deps.listTemplates(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.templates, nextCursor: page.nextCursor }, 200);
  });

  // Reads one template, with its words (D-125).
  app.get("/v1/templates/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("templates:read")) return reply(c, READ_TEMPLATES_SCOPE);
    const id = c.req.param("id");
    if (!TEMPLATE_ID.test(id)) return reply(c, TEMPLATE_NOT_FOUND);
    const found = await deps.getTemplate(auth.caller, { templateId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.template, 200);
  });

  // Shows how a template reads with the values that the caller gives (D-137). It only reads: it
  // sends nothing, saves nothing and writes no log entry.
  app.post("/v1/templates/:id/preview", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("templates:read")) return reply(c, READ_TEMPLATES_SCOPE);
    const id = c.req.param("id");
    if (!TEMPLATE_ID.test(id)) return reply(c, TEMPLATE_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      previewTemplateSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const shown = await deps.previewTemplate(auth.caller, {
      templateId: id,
      ...(body.data.values === undefined ? {} : { values: body.data.values }),
    });
    if (!shown.ok) return reply(c, shown.error);
    return c.json(shown.preview, 200);
  });

  // Changes a template (D-125). Safe to repeat: a call that changes nothing says `changed: false`.
  app.patch("/v1/templates/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("templates:write")) return reply(c, WRITE_TEMPLATES_SCOPE);
    const id = c.req.param("id");
    if (!TEMPLATE_ID.test(id)) return reply(c, TEMPLATE_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      updateTemplateSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const changed = await deps.updateTemplate(auth.caller, {
      templateId: id,
      ...(body.data.name === undefined ? {} : { name: body.data.name }),
      ...(body.data.subject === undefined ? {} : { subject: body.data.subject }),
      ...(body.data.bodyText === undefined ? {} : { bodyText: body.data.bodyText }),
      ...(body.data.bodyHtml === undefined ? {} : { bodyHtml: body.data.bodyHtml }),
    });
    if (!changed.ok) return reply(c, changed.error);
    return c.json({ ...changed.template, changed: changed.changed }, 200);
  });

  // Deletes a template (D-129). A person has to approve first (D-098). The first call saves the
  // request and answers 202 with the approval ID, and deletes nothing. After a person approved it,
  // the same call deletes the template and answers 200. This route cannot approve anything.
  app.delete("/v1/templates/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("templates:write")) return reply(c, WRITE_TEMPLATES_SCOPE);
    const id = c.req.param("id");
    if (!TEMPLATE_ID.test(id)) return reply(c, TEMPLATE_NOT_FOUND);
    const removed = await deps.deleteTemplate(auth.caller, { templateId: id });
    if (!removed.ok) return reply(c, removed.error);
    if (removed.outcome === "approval_pending") {
      return c.json({ id, approval: { id: removed.approvalId, status: "pending" } }, 202);
    }
    return c.json({ id, deleted: true }, 200);
  });

  // Saves a segment (D-126): a rule for who a broadcast reaches. It sends nothing.
  app.post("/v1/segments", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("segments:write")) return reply(c, WRITE_SEGMENTS_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      createSegmentSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const idempotencyKey = c.req.header("idempotency-key");
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return reply(
        c,
        invalidRequest(
          "The Idempotency-Key must be 1 to 255 visible characters, with no spaces.",
          "Idempotency-Key",
        ),
      );
    }
    const made = await deps.createSegment(auth.caller, {
      name: body.data.name,
      rule: body.data.rule,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
    if (!made.ok) return reply(c, made.error);
    return c.json({ ...made.segment, created: made.created }, made.created ? 201 : 200);
  });

  // Lists the segments of the account, newest first, one page at a time (D-126).
  app.get("/v1/segments", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("segments:read")) return reply(c, READ_SEGMENTS_SCOPE);
    const query = readQuery(new URL(c.req.url).searchParams, listSegmentsQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor } = query.data;
    const page = await deps.listSegments(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.segments, nextCursor: page.nextCursor }, 200);
  });

  // Reads one segment, with its rule (D-126).
  app.get("/v1/segments/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("segments:read")) return reply(c, READ_SEGMENTS_SCOPE);
    const id = c.req.param("id");
    if (!SEGMENT_ID.test(id)) return reply(c, SEGMENT_NOT_FOUND);
    const found = await deps.getSegment(auth.caller, { segmentId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.segment, 200);
  });

  // Changes a segment (D-126). Safe to repeat: a call that changes nothing says `changed: false`.
  app.patch("/v1/segments/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("segments:write")) return reply(c, WRITE_SEGMENTS_SCOPE);
    const id = c.req.param("id");
    if (!SEGMENT_ID.test(id)) return reply(c, SEGMENT_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      updateSegmentSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const changed = await deps.updateSegment(auth.caller, {
      segmentId: id,
      ...(body.data.name === undefined ? {} : { name: body.data.name }),
      ...(body.data.rule === undefined ? {} : { rule: body.data.rule }),
    });
    if (!changed.ok) return reply(c, changed.error);
    return c.json({ ...changed.segment, changed: changed.changed }, 200);
  });

  // Deletes a segment (D-129). A person has to approve first (D-098). The first call saves the
  // request and answers 202 with the approval ID, and deletes nothing. After a person approved it,
  // the same call deletes the segment and answers 200. A segment that a broadcast uses is kept
  // (409). This route cannot approve anything.
  app.delete("/v1/segments/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("segments:write")) return reply(c, WRITE_SEGMENTS_SCOPE);
    const id = c.req.param("id");
    if (!SEGMENT_ID.test(id)) return reply(c, SEGMENT_NOT_FOUND);
    const removed = await deps.deleteSegment(auth.caller, { segmentId: id });
    if (!removed.ok) return reply(c, removed.error);
    if (removed.outcome === "approval_pending") {
      return c.json({ id, approval: { id: removed.approvalId, status: "pending" } }, 202);
    }
    return c.json({ id, deleted: true }, 200);
  });

  // Counts who is in a segment today (D-126): two numbers, no address and no name.
  app.get("/v1/segments/:id/count", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("segments:read")) return reply(c, READ_SEGMENTS_SCOPE);
    const id = c.req.param("id");
    if (!SEGMENT_ID.test(id)) return reply(c, SEGMENT_NOT_FOUND);
    const counted = await deps.countSegment(auth.caller, { segmentId: id });
    if (!counted.ok) return reply(c, counted.error);
    return c.json(counted.count, 200);
  });

  app.all("/v1/segments", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET to list segments, or POST to save one.",
    });
  });

  app.all("/v1/templates/:id/preview", (c) => {
    c.header("Allow", "POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use POST to preview a template.",
    });
  });

  app.all("/v1/templates", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET to list templates, or POST to save one.",
    });
  });

  app.all("/v1/broadcasts", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET or POST for this route.",
    });
  });

  app.all("/v1/keys", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET or POST for this route.",
    });
  });

  app.all("/v1/activity", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  // Reads one sender identity by its ID (D-070). Only GET is on this path for now. Another method
  // gets the "no such route" answer, because the next pieces (change, remove) will take it.
  app.get("/v1/senders/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read domains. Use a key with the domains:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a sender that does not exist,
    // without a database call.
    if (!SENDER_ID.test(id)) {
      return reply(c, {
        code: "sender_not_found",
        message: "No sender with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getSender(auth.caller, { senderId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.sender, 200);
  });

  // Makes a sender identity (D-113). Safe to repeat: the same address and name gives the same
  // sender, so it does not read an Idempotency-Key. 201 when new, 200 when it was there.
  app.post("/v1/senders", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:write")) return reply(c, WRITE_SENDERS_SCOPE);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      createSenderSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const made = await deps.createSender(auth.caller, body.data);
    if (!made.ok) return reply(c, made.error);
    return c.json({ ...made.sender, created: made.created }, made.created ? 201 : 200);
  });

  // Renames a sender (D-113): the name that people see. The address does not change.
  app.patch("/v1/senders/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:write")) return reply(c, WRITE_SENDERS_SCOPE);
    const id = c.req.param("id");
    if (!SENDER_ID.test(id)) return reply(c, SENDER_NOT_FOUND);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      renameSenderSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const renamed = await deps.renameSender(auth.caller, {
      senderId: id,
      fromName: body.data.fromName,
    });
    if (!renamed.ok) return reply(c, renamed.error);
    return c.json({ ...renamed.sender, changed: renamed.changed }, 200);
  });

  // Removes a sender (D-113). A person has to approve first (D-098). The first call saves the
  // request and answers 202 with the approval ID, and deletes nothing. After a person approved it,
  // the same call deletes the sender and answers 200. This route cannot approve anything.
  app.delete("/v1/senders/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("domains:write")) return reply(c, WRITE_SENDERS_SCOPE);
    const id = c.req.param("id");
    if (!SENDER_ID.test(id)) return reply(c, SENDER_NOT_FOUND);
    const removed = await deps.deleteSender(auth.caller, { senderId: id });
    if (!removed.ok) return reply(c, removed.error);
    if (removed.outcome === "approval_pending") {
      return c.json({ id, approval: { id: removed.approvalId, status: "pending" } }, 202);
    }
    return c.json({ id, deleted: true }, 200);
  });

  app.all("/v1/senders", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET or POST for this route.",
    });
  });

  // Lists the stream pauses of the account, newest first, one page at a time (D-069).
  app.get("/v1/streams/pauses", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    // The scope is checked before the query. Core checks it again. A door cannot skip it.
    if (!auth.caller.scopes.includes("emails:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      });
    }
    const query = readQuery(new URL(c.req.url).searchParams, listPausesQuery);
    if (!query.ok) return reply(c, query.error);
    const { limit, cursor, stream, reason, status, since, until, liftedSince, liftedUntil } =
      query.data;
    const page = await deps.listPauses(auth.caller, {
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(stream === undefined ? {} : { stream }),
      ...(reason === undefined ? {} : { reason }),
      ...(status === undefined ? {} : { status }),
      ...(since === undefined ? {} : { since: new Date(since) }),
      ...(until === undefined ? {} : { until: new Date(until) }),
      ...(liftedSince === undefined ? {} : { liftedSince: new Date(liftedSince) }),
      ...(liftedUntil === undefined ? {} : { liftedUntil: new Date(liftedUntil) }),
    });
    if (!page.ok) return reply(c, page.error);
    return c.json({ data: page.pauses, nextCursor: page.nextCursor }, 200);
  });

  // Reads one stream pause by its ID (D-075). Only GET is on this path. Another method gets the "no
  // such route" answer.
  app.get("/v1/streams/pauses/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("emails:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read emails. Use a key with the emails:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a pause that does not exist,
    // without a database call.
    if (!PAUSE_ID.test(id)) {
      return reply(c, {
        code: "pause_not_found",
        message: "No pause with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getPause(auth.caller, { pauseId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.pause, 200);
  });

  app.all("/v1/streams/pauses", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/streams", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  // Reads one suppression by its ID (D-071). Only GET is on this path for now. Another method gets
  // the "no such route" answer, because later pieces may take it.
  app.get("/v1/suppressions/:id", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    if (!auth.caller.scopes.includes("contacts:read")) {
      return reply(c, {
        code: "missing_scope",
        message: "This API key cannot read suppressions. Use a key with the contacts:read scope.",
      });
    }
    const id = c.req.param("id");
    // An ID that cannot be one of ours gets the same answer as a suppression that does not exist,
    // without a database call.
    if (!SUPPRESSION_ID.test(id)) {
      return reply(c, {
        code: "suppression_not_found",
        message: "No suppression with this ID. Check the ID and try again.",
        field: "id",
      });
    }
    const found = await deps.getSuppression(auth.caller, { suppressionId: id });
    if (!found.ok) return reply(c, found.error);
    return c.json(found.suppression, 200);
  });

  // Blocks all mail to one address, by hand (D-108). Safe to repeat, so it does not read an
  // Idempotency-Key. It only adds a block: no route removes one. Core checks the scope and the
  // address.
  app.post("/v1/suppressions", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      blockAddressSchema,
      "The request body is too big. Send a smaller request.",
    );
    if (!body.ok) return reply(c, body.error);
    const blocked = await deps.blockAddress(auth.caller, { email: body.data.email });
    if (!blocked.ok) return reply(c, blocked.error);
    return c.json(blocked.suppression, blocked.created ? 201 : 200);
  });

  // Blocks many addresses by hand in one call (D-111). All addresses are checked first. Safe to
  // repeat, so it does not read an Idempotency-Key. Core checks the scope, the count and the
  // addresses.
  app.post("/v1/suppressions/import", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      blockAddressesSchema,
      "The request body is too big. Send a smaller request, or split the list into more than one call.",
    );
    if (!body.ok) return reply(c, body.error);
    const done = await deps.blockAddresses(auth.caller, { emails: body.data.emails });
    if (!done.ok) return reply(c, done.error);
    return c.json(
      { total: done.total, created: done.created, alreadyBlocked: done.alreadyBlocked },
      200,
    );
  });

  // Unsubscribes many contacts in one call (D-111). All IDs are checked first. Safe to repeat.
  app.post("/v1/contacts/unsubscribe", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    const body = await readJsonBody(
      c.req.raw,
      deps.maxRequestBytes,
      unsubscribeContactsSchema,
      "The request body is too big. Send a smaller request, or split the list into more than one call.",
    );
    if (!body.ok) return reply(c, body.error);
    const done = await deps.unsubscribeContacts(auth.caller, { contactIds: body.data.contactIds });
    if (!done.ok) return reply(c, done.error);
    return c.json(
      { total: done.total, created: done.created, alreadyBlocked: done.alreadyBlocked },
      200,
    );
  });

  app.all("/v1/suppressions", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET to list suppressions, or POST to block an address.",
    });
  });

  // Unsubscribes one contact on request (D-108). Stops marketing only. Safe to repeat. The scope is
  // checked first, then the ID, in core.
  app.post("/v1/contacts/:id/unsubscribe", async (c) => {
    const auth = await callerOf(c);
    if (!auth.ok) return reply(c, auth.error);
    const done = await deps.unsubscribeContact(auth.caller, { contactId: c.req.param("id") });
    if (!done.ok) return reply(c, done.error);
    return c.json(done.suppression, done.created ? 201 : 200);
  });

  app.all("/v1/me", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/account", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/account/limits", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/account/sending", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/usage", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/stats", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/domains", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET or POST for this route.",
    });
  });

  app.all("/v1/events", (c) => {
    c.header("Allow", "GET");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET for this route.",
    });
  });

  app.all("/v1/emails", (c) => {
    c.header("Allow", "GET, POST");
    return reply(c, {
      code: "method_not_allowed",
      message: "Use GET to list emails, or POST to send one.",
    });
  });

  app.notFound((c) =>
    reply(c, { code: "not_found", message: "No such route. Check the URL and try again." }),
  );

  // An error we did not plan for. The answer says nothing about the cause, and the log holds
  // no text from it, because it could quote an address or a body.
  app.onError((_error, c) => {
    console.error(JSON.stringify({ event: "api_error" }));
    return reply(c, {
      code: "internal_error",
      message: "Something went wrong on our side. Try again in a moment.",
    });
  });

  return app;
}
