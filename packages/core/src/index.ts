export { domainOf, normalizeEmail } from "./email.js";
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
