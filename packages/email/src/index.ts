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
  buildUnsubscribeLink,
  checkUnsubscribeSecrets,
  readUnsubscribeToken,
  UNSUBSCRIBE_PATH,
  type UnsubscribeConfig,
} from "./unsubscribe.js";
