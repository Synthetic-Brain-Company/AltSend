// The rules for one SES sending slot. It is pure: no clock, no storage, no network.
// The rate-limiter Durable Object keeps the state and calls this one request at a time,
// so two sends can never take the same slot. Every SES call asks here first.
//
// Two limits:
// - The account send rate (messages per second, with a short burst). Both streams use it.
//   It is a limit set by SES. A send that is over it waits `retryAfterMs`. It is not dropped.
// - A daily cap for marketing, for warm-up. Only marketing uses it. It can be one number, and it
//   can also follow a warm-up schedule that gives a number for each day (D-132).
//
// Transactional mail is never held by the marketing cap. `CLAUDE.md` hard rule 3.
// All numbers come from settings. Nothing here is a fixed limit.

export type Stream = "transactional" | "marketing";

// The warm-up of the marketing stream (D-132). A new sending account must send a little at
// first, and more each day. The schedule gives the most marketing sends for each day.
export type MarketingWarmUp = {
  // The first day of the warm-up, as YYYY-MM-DD in UTC. Before it, the first number holds.
  startDay: string;
  // The most marketing sends on each day. The first number is for the start day, the second for
  // the day after, and so on. After the last day the warm-up is over, and only
  // `marketingDailyCap` holds. A number may be 0, which holds all marketing for that day.
  dailyCaps: number[];
};

export type SendLimiterConfig = {
  // Sends per second that SES allows this account.
  ratePerSecond: number;
  // Most sends allowed at once after a quiet time. At least 1.
  burst: number;
  // Marketing sends allowed per UTC day. `null` means no daily cap.
  marketingDailyCap: number | null;
  // The warm-up schedule for marketing (D-132). Nothing, or `null`, means no schedule. When both
  // a schedule and `marketingDailyCap` apply on a day, the lower number holds.
  marketingWarmUp?: MarketingWarmUp | null | undefined;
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
  const warmUp = config.marketingWarmUp;
  if (warmUp !== null && warmUp !== undefined) {
    if (!isRealDay(warmUp.startDay)) {
      throw new Error("marketingWarmUp.startDay must be a real day as YYYY-MM-DD.");
    }
    if (
      warmUp.dailyCaps.length === 0 ||
      warmUp.dailyCaps.some((value) => !Number.isSafeInteger(value) || value < 0)
    ) {
      throw new Error(
        "marketingWarmUp.dailyCaps must be a list of at least one whole number of at least 0.",
      );
    }
  }
}

// True for a day such as 2026-12-22 that exists. "2026-02-30" does not.
function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

// The most marketing sends allowed on one UTC day, as YYYY-MM-DD (D-132). `null` means no cap.
// With a warm-up schedule, the number of the day holds, and the lower of it and
// `marketingDailyCap` wins. Before the start day, the first number of the schedule holds, so an
// early start is never faster than the plan. After the last day of the schedule, only
// `marketingDailyCap` holds. Transactional mail never asks this.
export function marketingCapForDay(config: SendLimiterConfig, day: string): number | null {
  const steady = config.marketingDailyCap;
  const warmUp = config.marketingWarmUp;
  if (warmUp === null || warmUp === undefined) return steady;
  const daysIn = Math.floor((Date.parse(day) - Date.parse(warmUp.startDay)) / DAY_MS);
  const step = warmUp.dailyCaps[Math.max(0, daysIn)];
  if (step === undefined) return steady;
  return steady === null ? step : Math.min(steady, step);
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
  const cap = marketingCapForDay(config, refilled.day);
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
