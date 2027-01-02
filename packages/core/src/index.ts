// The public limits, for the contract bundle of the docs (D-120).
export {
  DEFAULT_AUTO_PAUSE_RATES,
  DEFAULT_AUTO_PAUSE_SAMPLES,
  type MachineActivityConfig,
  readMachineActivityConfig,
} from "@altsend/safeguards";
export {
  type AccountRead,
  type GetAccountResult,
  type GetLimitsInput,
  type GetLimitsResult,
  type GetSendingResult,
  getAccountAs,
  getLimitsAs,
  getSendingAs,
  type LimitsRead,
  type SendingRead,
} from "./account.js";
export {
  type BulkAddressResult,
  blockAddressesAs,
  MAX_BULK_ADDRESSES,
  unsubscribeContactsAs,
} from "./address-bulk.js";
export {
  type BlockAddressResult,
  blockAddressAs,
  type UnsubscribeContactResult,
  unsubscribeContactAs,
} from "./address-control.js";
export {
  alertStreamPauses,
  buildPauseAlert,
  type PauseAlertConfig,
  type PauseAlertDeps,
  type PauseAlertSummary,
} from "./alert-stream-pauses.js";
export {
  API_KEY_APPROVAL_MODES,
  API_KEY_SCOPES,
  type ApiKeyApprovalMode,
  type ApiKeyScope,
  type AuthenticateResult,
  actorOf,
  authenticateApiKey,
  type CallerActor,
  type CreateApiKeyInput,
  type CreateApiKeyResult,
  createApiKey,
  generateKeySecret,
  hashKeySecret,
  type KeyCaller,
  MAX_DAILY_WRITE_LIMIT,
  mayAskApproval,
  NAME_MAX_LENGTH as MAX_KEY_NAME_LENGTH,
  type RevokeApiKeyResult,
  revokeApiKey,
} from "./api-keys.js";
export {
  type ApprovalKind,
  type ApprovalRead,
  type ApprovalStatus,
  approveApprovalAs,
  type DecideApprovalInput,
  type DecideApprovalResult,
  decideApprovalAs,
  expireApprovals,
  type GetApprovalResult,
  getApprovalAs,
  type ListApprovalsInput,
  type ListApprovalsResult,
  listApprovalsAs,
  type OpenApprovalInput,
  type OpenApprovalResult,
  openApproval,
  rejectApprovalAs,
  type UseApprovalInput,
  type UseApprovalResult,
  useApproval,
  type WithdrawApprovalResult,
  withdrawApprovalAs,
  withdrawOwnApprovalAsPerson,
} from "./approvals.js";
export {
  type BodyBucket,
  type BodyDeleteBucket,
  type BodyEraser,
  type BodyRef,
  type BodyStore,
  bodyKey,
  createR2BodyEraser,
  createR2BodyStore,
  isEmptyBody,
  type MessageBody,
  parseBody,
  serializeBody,
} from "./body-store.js";
export {
  type CancelBroadcastResult,
  cancelBroadcastAs,
} from "./broadcast-cancel.js";
export {
  type BroadcastResults,
  finishBroadcastOfMessage,
  finishBroadcastsOfMessages,
  type GetBroadcastResultsResult,
  getBroadcastResultsAs,
} from "./broadcast-results.js";
export {
  type ReleaseDueInput,
  type ReleaseDueResult,
  releaseDueBroadcasts,
  type ScheduleBroadcastResult,
  type SendBroadcastAsInput,
  type SendBroadcastInput,
  type SendBroadcastResult,
  scheduleBroadcastAs,
  sendBroadcastAs,
} from "./broadcast-send.js";
export {
  type BroadcastPreview,
  COPY_NAME_SUFFIX,
  copyName,
  type DuplicateBroadcastResult,
  duplicateBroadcastAs,
  type PreviewBroadcastResult,
  type PreviewProblem,
  previewBroadcastAs,
} from "./broadcast-tools.js";
export {
  BROADCAST_SCHEDULE_FILTERS,
  type BroadcastRead,
  type BroadcastScheduleFilter,
  type BroadcastStatus,
  type BroadcastSummary,
  type ChangeBroadcastResult,
  type CreateBroadcastDraftInput,
  type CreateBroadcastDraftResult,
  createBroadcastDraftAs,
  discardBroadcastAs,
  type GetBroadcastResult,
  getBroadcastAs,
  type ListBroadcastsInput,
  type ListBroadcastsResult,
  listBroadcastsAs,
  MAX_BROADCAST_HTML_LENGTH,
  MAX_BROADCAST_NAME_LENGTH,
  MAX_BROADCAST_SUBJECT_LENGTH,
  MAX_BROADCAST_TEXT_LENGTH,
  pullBackSendTimeAs,
  type RequestBroadcastSendResult,
  requestBroadcastSendAs,
  type UpdateBroadcastDraftInput,
  updateBroadcastDraftAs,
} from "./broadcasts.js";
export {
  type CheckAutoPauseConfig,
  type CheckAutoPauseInput,
  type CheckAutoPauseResult,
  checkAutoPause,
} from "./check-auto-pause.js";
export { type CleanSignInInput, type CleanSignInSummary, cleanSignIn } from "./clean-sign-in.js";
export {
  type DeleteContactResult,
  deleteContactAs,
  IMPORT_APPROVAL_THRESHOLD,
  type ImportContactsInput,
  type ImportContactsResult,
  importContactsAs,
  MAX_IMPORT_CONTACTS,
  type MergeContactsResult,
  mergeContactsAs,
} from "./contact-changes.js";
export {
  type CheckedDetails,
  type ContactDetailsInput,
  checkContactDetails,
  MAX_ATTRIBUTE_KEY_LENGTH,
  MAX_ATTRIBUTE_VALUE_LENGTH,
  MAX_ATTRIBUTES,
  MAX_NAME_LENGTH,
} from "./contact-details.js";
export {
  type ChangeContactInput,
  type ChangeContactResult,
  changeContactDetailsAs,
} from "./contact-update.js";
export {
  type CreateSenderIdentityInput,
  type CreateSenderIdentityResult,
  createSenderIdentity,
} from "./create-sender-identity.js";
export {
  type DeleteOldBodiesDeps,
  type DeleteOldBodiesInput,
  type DeleteOldBodiesSummary,
  deleteOldBodies,
} from "./delete-old-bodies.js";
export {
  type DeleteOldWordsDeps,
  type DeleteOldWordsInput,
  type DeleteOldWordsSummary,
  deleteOldBroadcastWords,
} from "./delete-old-words.js";
export {
  type DeleteSegmentResult,
  type DeleteTemplateResult,
  deleteSegmentAs,
  deleteTemplateAs,
} from "./delete-template-segment.js";
export { type DeliverMarketingDeps, deliverMarketingMessage } from "./deliver-marketing.js";
export {
  assertDeliverMessageConfig,
  type DeliverMessageConfig,
  type DeliverMessageDeps,
  type DeliverMessageInput,
  type DeliverMessageResult,
  type DeliveryFailureCode,
  deliverMessage,
  type RetryReason,
  type SendSlotAnswer,
  type SkipReason,
} from "./deliver-message.js";
export {
  type AddDomainInput,
  type AddDomainResult,
  addDomainAs,
  type DnsRecord,
  type DomainIdentityClient,
  type DomainIdentityFailure,
  type DomainIdentityState,
  dkimRecords,
  type GetDomainRecordsResult,
  getDomainRecordsAs,
  type RemoveDomainResult,
  removeDomainAs,
  type VerifyDomainResult,
  verifyDomainAs,
} from "./domain-setup.js";
export { domainOf, MAX_EMAIL_LENGTH, normalizeEmail } from "./email.js";
export { type ActiveStream, findActiveStreams } from "./find-active-streams.js";
export { type GetMessageResult, getMessageAs, type MessageView } from "./get-message.js";
export {
  type ChangeKeyResult,
  type ChangeKeySettingsInput,
  type CreateKeyAsInput,
  changeKeyAs,
  checkWriteLimit,
  createKeyAs,
  pauseKeyAs,
  type RotateKeyInput,
  type RotateKeyResult,
  resumeKeyAs,
  revokeKeyAs,
  rotateKeyAs,
  type UpdateKeyControlsInput,
  updateKeyControlsAs,
} from "./key-control.js";
export {
  type LiftPauseByIdResult,
  type LiftStreamPauseInput,
  type LiftStreamPauseResult,
  liftPauseAs,
  liftStreamPause,
} from "./lift-stream-pause.js";
export {
  type ConsentRead,
  type ListConsentsInput,
  type ListConsentsResult,
  listConsentsAs,
} from "./list-consents.js";
export {
  type GetKeyResult,
  getKeyAs,
  type KeyRead,
  type ListKeysInput,
  type ListKeysResult,
  listKeysAs,
} from "./list-keys.js";
export {
  DEFAULT_PAGE_SIZE,
  type ListMessagesInput,
  type ListMessagesResult,
  listMessagesAs,
  MAX_PAGE_SIZE,
  type MessageListItem,
} from "./list-messages.js";
export {
  type GetPauseResult,
  getPauseAs,
  type ListPausesInput,
  type ListPausesResult,
  listPausesAs,
  type PauseRead,
} from "./list-pauses.js";
export {
  type GetSenderResult,
  getSenderAs,
  type ListSendersInput,
  type ListSendersResult,
  listSendersAs,
  type SenderRead,
} from "./list-senders.js";
export {
  type GetSuppressionResult,
  getSuppressionAs,
  type ListSuppressionsInput,
  type ListSuppressionsResult,
  listSuppressionsAs,
  type SuppressionRead,
} from "./list-suppressions.js";
export {
  type AddListContactsResult,
  addListContactsAs,
  type CreateListResult,
  createListAs,
  type DeleteListResult,
  deleteListAs,
  type GetListResult,
  getListAs,
  type ListContactListsInput,
  type ListContactListsResult,
  type ListContactView,
  type ListListContactsInput,
  type ListListContactsResult,
  type ListListsInput,
  type ListListsResult,
  type ListSummary,
  listContactListsAs,
  listListContactsAs,
  listListsAs,
  MAX_LIST_ADD,
  MAX_LIST_NAME_LENGTH,
  type RemoveListContactResult,
  type RenameListResult,
  removeListContactAs,
  renameListAs,
} from "./lists.js";
export type { SegmentRead, SegmentSummary } from "./load-segment.js";
export { loadSenderDomainConfig } from "./load-sender-domain-config.js";
export { readMarketingCeiling } from "./marketing-ceiling.js";
export {
  type PauseReason,
  type PauseStreamInput,
  type PauseStreamResult,
  pauseStream,
  type StreamName,
} from "./pause-stream.js";
export { PERSON_ROLES, type PersonCaller, type PersonRole } from "./person-caller.js";
export {
  PERSON_READ_SCOPES,
  PERSON_WRITE_SCOPES,
  readerFor,
  writerFor,
} from "./person-scopes.js";
export { type ContactForWords, contactValues, fillWords, type Words } from "./personalize.js";
export { ALWAYS_THERE, type PlaceholderPlace, placeholderMessage } from "./placeholders.js";
export {
  type ActivityRead,
  type GetActivityEntryResult,
  getActivityEntryAs,
  type ReadActivityInput,
  type ReadActivityResult,
  readActivityAs,
} from "./read-activity.js";
export {
  type ContactRead,
  type GetContactResult,
  getContactAs,
  type ListContactsInput,
  type ListContactsResult,
  listContactsAs,
} from "./read-contacts.js";
export {
  type DomainRead,
  type GetDomainResult,
  getDomainAs,
  type ListDomainsInput,
  type ListDomainsResult,
  listDomainsAs,
} from "./read-domains.js";
export {
  type EventType,
  type GetStatsInput,
  type GetStatsResult,
  getStatsAs,
  MAX_STATS_WINDOW_DAYS,
  type MessageStatus,
  type StatsView,
} from "./read-stats.js";
export {
  type GetStreamsResult,
  getStreamsAs,
  type StreamStatus,
} from "./read-streams.js";
export {
  type RecheckDomainsInput,
  type RecheckDomainsSummary,
  recheckPendingDomains,
} from "./recheck-domains.js";
export {
  type EmailEventType,
  type RecordEmailEventInput,
  type RecordEmailEventResult,
  recordEmailEvent,
} from "./record-email-event.js";
export { recordEmailEventByMessageId } from "./record-email-event-by-message.js";
export {
  type RecordEngagementInput,
  type RecordEngagementResult,
  recordEngagement,
} from "./record-engagement.js";
export {
  type ConsentSource,
  MAX_CONSENT_NOTE_LENGTH,
  type RecordOptInInput,
  type RecordOptInResult,
  recordOptIn,
} from "./record-opt-in.js";
export {
  type EventView,
  type GetEventResult,
  getEventAs,
  type SearchEventsInput,
  type SearchEventsResult,
  searchEventsAs,
} from "./search-events.js";
export {
  checkSegmentRule,
  MAX_SEGMENT_CONDITIONS,
  type SegmentCondition,
  type SegmentRule,
} from "./segment-rule.js";
export {
  type ChangeSegmentResult,
  type CountSegmentResult,
  type CreateSegmentInput,
  type CreateSegmentResult,
  countSegmentAs,
  createSegmentAs,
  type GetSegmentResult,
  getSegmentAs,
  type ListSegmentsResult,
  listSegmentsAs,
  MAX_SEGMENT_NAME_LENGTH,
  type SegmentCount,
  type UpdateSegmentInput,
  updateSegmentAs,
} from "./segments.js";
export {
  type Actor,
  type SendTransactionalDeps,
  type SendTransactionalInput,
  type SendTransactionalResult,
  type ServiceError,
  sendTransactional,
} from "./send-transactional.js";
export { type SendAsInput, sendTransactionalAs } from "./send-transactional-as.js";
export {
  type CreateSenderResult,
  createSenderAs,
  type DeleteSenderResult,
  deleteSenderAs,
  type RenameSenderResult,
  renameSenderAs,
} from "./sender-control.js";
export { parseSesEventJob, type SesEventJob } from "./ses-event-job.js";
export {
  MAX_SOFT_BOUNCE_LIMIT,
  MAX_SOFT_BOUNCE_WINDOW_DAYS,
  MIN_SOFT_BOUNCE_LIMIT,
  readSoftBounceRule,
  type SoftBounceRule,
} from "./soft-bounce-rule.js";
export {
  type SuppressAddressInput,
  type SuppressAddressResult,
  type SuppressionReason,
  suppressAddress,
} from "./suppress-address.js";
export {
  failStuckClaims,
  findStaleQueuedMessages,
  markMessagesQueued,
  type QueuedMessage,
  type SweepStream,
} from "./sweep-queued.js";
export {
  emailCheckMail,
  passwordResetMail,
  type SystemMailConfig,
  type SystemMailInput,
  type SystemMailResult,
  type SystemMailText,
  sendSystemMail,
  teamInviteMail,
} from "./system-mail.js";
export {
  type AcceptInviteResult,
  acceptInviteAs,
  INVITE_ROLES,
  INVITE_VALID_MS,
  type InviteMemberInput,
  type InviteMemberOptions,
  type InviteMemberResult,
  type InviteRead,
  type InviteStatus,
  inviteMemberAs,
  type ListInvitesInput,
  type ListInvitesResult,
  listInvitesAs,
  listMyAccounts,
  type MyAccount,
  makeInviteToken,
  type RevokeInviteResult,
  revokeInviteAs,
} from "./team-invites.js";
export {
  type ChangeMemberRoleResult,
  changeMemberRoleAs,
  type ListTeamMembersInput,
  type ListTeamMembersResult,
  listTeamMembersAs,
  type MemberRead,
  type RemoveMemberResult,
  removeMemberAs,
} from "./team-members.js";
export {
  type ChangeTemplateResult,
  type CreateTemplateInput,
  type CreateTemplateResult,
  createTemplateAs,
  type FilledTemplate,
  fillTemplateForSend,
  type GetTemplateResult,
  getTemplateAs,
  type ListTemplatesResult,
  listTemplatesAs,
  MAX_TEMPLATE_HTML_LENGTH,
  MAX_TEMPLATE_NAME_LENGTH,
  MAX_TEMPLATE_SUBJECT_LENGTH,
  MAX_TEMPLATE_TEXT_LENGTH,
  MAX_TEMPLATE_VALUE_LENGTH,
  MAX_TEMPLATE_VALUES,
  type PreviewTemplateResult,
  previewTemplateAs,
  type TemplatePreview,
  type TemplateRead,
  type TemplateSummary,
  type UpdateTemplateInput,
  updateTemplateAs,
} from "./templates.js";
export {
  findUnsubscribeTarget,
  type UnsubscribeByMessageResult,
  type UnsubscribeTarget,
  unsubscribeByMessage,
} from "./unsubscribe-by-message.js";
export {
  type ContactView,
  type UpsertContactInput,
  type UpsertContactResult,
  upsertContactAs,
} from "./upsert-contact.js";
export {
  type GetUsageInput,
  type GetUsageResult,
  getUsageAs,
  monthRange,
  type UsageView,
} from "./usage.js";
