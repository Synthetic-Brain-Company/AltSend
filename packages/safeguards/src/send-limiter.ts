// The rules for one SES sending slot. It is pure: no clock, no storage, no network.
// The rate-limiter Durable Object keeps the state and calls this one request at a time,
// so two sends can never take the same slot. Every SES call asks here first.
//
// Two limits:
// - The account send rate (messages per second, with a short burst). Both streams use it.
//   It is a limit set by SES. A send that is over it waits `retryAfterMs`. It is not dropped.
// - A daily cap for marketing, for warm-up. Only marketing uses it.
//
// Transactional mail is never held by the marketing cap. `CLAUDE.md` hard rule 3.
// All numbers come from settings. Nothing here is a fixed limit.

export type Stream = "transactional" | "marketing";

export type SendLimiterConfig = {
  // Sends per second that SES allows this account.
  ratePerSecond: number;
  // Most sends allowed at once after a quiet time. At least 1.
  burst: number;
  // Marketing sends allowed per UTC day. `null` means no daily cap.
  marketingDailyCap: number | null;
};

export type SendLimiterState = {
  // Slots free now. Can hold a fraction.
  tokens: number;
  // Time of the last refill, in milliseconds since 1970.
  refilledAt: number;
  // The UTC day the marketing count belongs to, as YYYY-MM-DD.
  day: string;
  marketingSentToday: number;
};

export type SendLimiterDecision =
  | { allowed: true; state: SendLimiterState }
  | {
      allowed: false;
      // Why the send must wait.
      reason: "rate" | "marketing_daily_cap";
      // Wait this long, then ask again.
      retryAfterMs: number;
      state: SendLimiterState;
    };

const DAY_MS = 86_400_000;
// Float sums can land a hair under 1. This keeps a send that waited long enough from failing.
const EPSILON = 1e-9;

export function assertSendLimiterConfig(config: SendLimiterConfig): void {
  if (!Number.isFinite(config.ratePerSecond) || config.ratePerSecond <= 0) {
    throw new Error("ratePerSecond must be a number above 0.");
  }
  if (!Number.isFinite(config.burst) || config.burst < 1) {
    throw new Error("burst must be a number of at least 1.");
  }
  const cap = config.marketingDailyCap;
  if (cap !== null && (!Number.isInteger(cap) || cap < 0)) {
    throw new Error("marketingDailyCap must be null or a whole number of at least 0.");
  }
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

// The first state. It starts with a full burst, so the first sends are not slowed.
export function initialSendLimiterState(config: SendLimiterConfig, now: number): SendLimiterState {
  assertSendLimiterConfig(config);
  return { tokens: config.burst, refilledAt: now, day: utcDay(now), marketingSentToday: 0 };
}

// Asks for one send slot. It returns the new state, which the caller must save.
// A denied answer still returns a state (refilled, day rolled), and uses no slot.
export function trySendSlot(
  config: SendLimiterConfig,
  state: SendLimiterState,
  stream: Stream,
  now: number,
): SendLimiterDecision {
  assertSendLimiterConfig(config);

  // A clock that goes back counts as no time passing.
  const elapsedMs = Math.max(0, now - state.refilledAt);
  const refilled: SendLimiterState = {
    tokens: Math.min(config.burst, state.tokens + (elapsedMs / 1000) * config.ratePerSecond),
    refilledAt: Math.max(now, state.refilledAt),
    day: state.day,
    marketingSentToday: state.marketingSentToday,
  };

  const today = utcDay(now);
  if (today > refilled.day) {
    refilled.day = today;
    refilled.marketingSentToday = 0;
  }

  // The marketing cap comes first, so a capped marketing send takes no rate slot.
  const cap = config.marketingDailyCap;
  if (stream === "marketing" && cap !== null && refilled.marketingSentToday >= cap) {
    const nextMidnight = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
    return {
      allowed: false,
      reason: "marketing_daily_cap",
      retryAfterMs: nextMidnight - now,
      state: refilled,
    };
  }

  if (refilled.tokens + EPSILON < 1) {
    return {
      allowed: false,
      reason: "rate",
      retryAfterMs: Math.ceil(((1 - refilled.tokens) / config.ratePerSecond) * 1000),
      state: refilled,
    };
  }

  return {
    allowed: true,
    state: {
      ...refilled,
      tokens: Math.max(0, refilled.tokens - 1),
      marketingSentToday:
        stream === "marketing" ? refilled.marketingSentToday + 1 : refilled.marketingSentToday,
    },
  };
}
