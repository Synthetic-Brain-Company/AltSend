export {
  type AutoPauseConfig,
  type AutoPauseDecision,
  type AutoPauseInput,
  type AutoPauseReason,
  assertAutoPauseConfig,
  DEFAULT_AUTO_PAUSE_RATES,
  DEFAULT_AUTO_PAUSE_SAMPLES,
  evaluateAutoPause,
} from "./auto-pause.js";
export {
  assertSendLimiterConfig,
  initialSendLimiterState,
  type MarketingWarmUp,
  marketingCapForDay,
  type SendLimiterConfig,
  type SendLimiterDecision,
  type SendLimiterState,
  type Stream,
  trySendSlot,
} from "./send-limiter.js";
export {
  checkSenderDomain,
  type SenderDomainCheck,
  type SenderDomainConfig,
} from "./sender-domain.js";
