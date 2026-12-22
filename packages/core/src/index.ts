export { domainOf, normalizeEmail } from "./email.js";
export {
  type ConsentSource,
  MAX_CONSENT_NOTE_LENGTH,
  type RecordOptInInput,
  type RecordOptInResult,
  recordOptIn,
} from "./record-opt-in.js";
export {
  type Actor,
  type SendTransactionalInput,
  type SendTransactionalResult,
  type ServiceError,
  sendTransactional,
} from "./send-transactional.js";
export {
  type SuppressAddressInput,
  type SuppressAddressResult,
  type SuppressionReason,
  suppressAddress,
} from "./suppress-address.js";
