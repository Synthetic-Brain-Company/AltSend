export { type Footer, previewFooter, unsubscribeFooter } from "./footer.js";
export { buildRawMime, type MimeError, type MimeInput, type MimeResult } from "./mime.js";
export {
  type FetchLike,
  MESSAGE_ID_TAG,
  type SendRawEmailInput,
  type SendRawEmailResult,
  type SesConfig,
  type SesError,
  type SesErrorCode,
  sendRawEmail,
} from "./ses.js";
export {
  createEmailIdentity,
  deleteEmailIdentity,
  getEmailIdentity,
  type IdentityDeleteResult,
  type IdentityDkimStatus,
  type IdentityError,
  type IdentityErrorCode,
  type IdentityInfo,
  type IdentityResult,
  identityState,
} from "./ses-identity.js";
export {
  type FillMode,
  fillPlaceholders,
  MAX_FALLBACK_LENGTH,
  MAX_PLACEHOLDER_NAME_LENGTH,
  type Placeholder,
  type PlaceholderProblem,
  type ReadPlaceholders,
  readPlaceholders,
} from "./template.js";
export {
  isTestEnvironment,
  type OutboxBucket,
  readFromTestOutbox,
  storeInTestOutbox,
  TEST_OUTBOX_PREFIX,
} from "./test-outbox.js";
export {
  addTracking,
  buildClickLink,
  buildOpenLink,
  CLICK_PATH,
  type ClickTarget,
  MAX_TRACKED_URL_LENGTH,
  OPEN_PATH,
  readClickToken,
  readOpenToken,
  trackableUrl,
} from "./tracking.js";
export {
  buildUnsubscribeLink,
  checkUnsubscribeSecrets,
  readUnsubscribeToken,
  UNSUBSCRIBE_PATH,
  type UnsubscribeConfig,
} from "./unsubscribe.js";
