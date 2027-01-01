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
  DEFAULT_MACHINE_MIN_SECONDS,
  DEFAULT_MACHINE_NETWORKS,
  type EngagementInput,
  isLikelyMachine,
  MAX_MACHINE_MIN_SECONDS,
  type MachineActivityConfig,
  readMachineActivityConfig,
} from "./machine-activity.js";
export {
  assertSendLimiterConfig,
  initialSendLimiterState,
  type MarketingAccountDecision,
  type MarketingAccountState,
  type MarketingWarmUp,
  marketingCapForDay,
  type SendLimiterConfig,
  type SendLimiterDecision,
  type SendLimiterState,
  type Stream,
  tryMarketingAccountSlot,
  trySendSlot,
} from "./send-limiter.js";
export {
  checkSenderDomain,
  type SenderDomainCheck,
  type SenderDomainConfig,
} from "./sender-domain.js";
