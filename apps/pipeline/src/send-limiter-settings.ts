import {
  assertSendLimiterConfig,
  type MarketingWarmUp,
  type SendLimiterConfig,
} from "@altsend/safeguards";

// The three settings of the send limiter. Cloudflare gives every setting as text.
// None has a default: a missing setting must stop the limiter, so a wrong number can never
// slip into production. All numbers come from settings (CLAUDE.md hard rule 9, D-011).
export type SendLimiterSettings = {
  // Sends per second that SES allows this account, such as "14".
  SES_RATE_PER_SECOND?: string;
  // Most sends allowed at once after a quiet time, such as "14".
  SES_BURST?: string;
  // Marketing sends allowed per UTC day: a whole number, or "none" for no cap.
  MARKETING_DAILY_CAP?: string;
  // The warm-up schedule of the marketing stream (D-132). Both are optional, and both must be set
  // together. `MARKETING_WARMUP_START` is the first day, as YYYY-MM-DD in UTC, such as
  // "2026-12-22". `MARKETING_WARMUP_DAILY_CAPS` is the most marketing sends for each day, from
  // that day on, as whole numbers separated by commas, such as "50,100,200,500". After the last
  // day, only `MARKETING_DAILY_CAP` holds. Only marketing reads them.
  MARKETING_WARMUP_START?: string;
  MARKETING_WARMUP_DAILY_CAPS?: string;
  // How marketing shares the send rate and the day (D-147). Both are optional, and both are read
  // for a marketing send only. `MARKETING_RESERVED_SLOTS` is a whole number of slots of the burst
  // that marketing may not take, so transactional goes first when the rate is short, such as "2".
  // Not set means 0. `MARKETING_ACCOUNT_DAILY_CAP` is the most marketing sends that one account
  // may make per UTC day: a whole number, or "none". Not set means "none".
  MARKETING_RESERVED_SLOTS?: string;
  MARKETING_ACCOUNT_DAILY_CAP?: string;
};

// The most days that a schedule may have. A plain bound on the size of the setting.
const MAX_WARMUP_DAYS = 366;

// A plain number: digits, and at most one dot with digits after it. No sign, no spaces, no
// exponent and no hex, so "1e3" or " 5 " cannot slip in as a different number than it looks.
const PLAIN_NUMBER = /^\d+(\.\d+)?$/;
const WHOLE_NUMBER = /^\d+$/;

function required(settings: SendLimiterSettings, name: keyof SendLimiterSettings): string {
  const value = settings[name];
  if (value === undefined || value === "") {
    throw new Error(`The setting ${name} is not set. Set it in the Cloudflare settings and retry.`);
  }
  return value;
}

function plainNumber(settings: SendLimiterSettings, name: "SES_RATE_PER_SECOND" | "SES_BURST") {
  const value = required(settings, name);
  if (!PLAIN_NUMBER.test(value)) {
    throw new Error(`The setting ${name} must be a plain number above 0, such as 14. Fix it.`);
  }
  return Number(value);
}

// Turns the settings into the limiter's config. It throws on a missing or bad setting, because
// that is a mistake in our own setup and not a user error.
export function readSendLimiterConfig(settings: SendLimiterSettings): SendLimiterConfig {
  const cap = required(settings, "MARKETING_DAILY_CAP");
  if (cap !== "none" && !WHOLE_NUMBER.test(cap)) {
    throw new Error(
      "The setting MARKETING_DAILY_CAP must be a whole number, or the word none. Fix it.",
    );
  }
  const config: SendLimiterConfig = {
    ratePerSecond: plainNumber(settings, "SES_RATE_PER_SECOND"),
    burst: plainNumber(settings, "SES_BURST"),
    marketingDailyCap: cap === "none" ? null : Number(cap),
  };
  // The limits that are not about the text: a rate above 0 and a burst of at least 1.
  assertSendLimiterConfig(config);
  return config;
}

// Reads the warm-up schedule of the marketing stream (D-132). Not set (both empty) means no
// schedule: `null`. A schedule needs both settings. This is read apart from
// `readSendLimiterConfig`, and only for a marketing send, so a mistake in these two settings can
// stop marketing mail and can never stop a transactional send. An error names the setting and
// never shows the value.
export function readMarketingWarmUp(settings: SendLimiterSettings): MarketingWarmUp | null {
  const start = settings.MARKETING_WARMUP_START ?? "";
  const caps = settings.MARKETING_WARMUP_DAILY_CAPS ?? "";
  if (start === "" && caps === "") return null;
  if (start === "") {
    throw new Error(
      "The setting MARKETING_WARMUP_START is not set, but MARKETING_WARMUP_DAILY_CAPS is. Set both, or remove both.",
    );
  }
  if (caps === "") {
    throw new Error(
      "The setting MARKETING_WARMUP_DAILY_CAPS is not set, but MARKETING_WARMUP_START is. Set both, or remove both.",
    );
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    throw new Error(
      "The setting MARKETING_WARMUP_START must be a day as YYYY-MM-DD, such as 2026-12-22. Fix it.",
    );
  }
  if (!/^\d+(,\d+)*$/.test(caps)) {
    throw new Error(
      "The setting MARKETING_WARMUP_DAILY_CAPS must be whole numbers separated by commas, with no spaces, such as 50,100,200. Fix it.",
    );
  }
  const dailyCaps = caps.split(",").map(Number);
  if (
    dailyCaps.length > MAX_WARMUP_DAYS ||
    dailyCaps.some((value) => !Number.isSafeInteger(value))
  ) {
    throw new Error(
      "The setting MARKETING_WARMUP_DAILY_CAPS has too many days, or a number that is too big. Fix it.",
    );
  }
  const warmUp: MarketingWarmUp = { startDay: start, dailyCaps };
  try {
    // The same checks that the limiter makes, so a day that does not exist (2026-02-30) is found.
    assertSendLimiterConfig({
      ratePerSecond: 1,
      burst: 1,
      marketingDailyCap: null,
      marketingWarmUp: warmUp,
    });
  } catch {
    throw new Error(
      "The setting MARKETING_WARMUP_START must be a day that exists, such as 2026-12-22. Fix it.",
    );
  }
  return warmUp;
}

// What marketing shares (D-147). It is read apart from `readSendLimiterConfig`, and only for a
// marketing send, so a mistake in these two settings can stop marketing mail and can never stop a
// transactional send (CLAUDE.md, rule 3). Not set means no reserve and no cap for an account. An
// error names the setting and never shows the value.
export function readMarketingShare(settings: SendLimiterSettings): {
  marketingReservedSlots: number;
  marketingAccountDailyCap: number | null;
} {
  const reserved = settings.MARKETING_RESERVED_SLOTS ?? "";
  const cap = settings.MARKETING_ACCOUNT_DAILY_CAP ?? "";
  if (reserved !== "" && !WHOLE_NUMBER.test(reserved)) {
    throw new Error(
      "The setting MARKETING_RESERVED_SLOTS must be a whole number, such as 2. Fix it.",
    );
  }
  if (cap !== "" && cap !== "none" && !WHOLE_NUMBER.test(cap)) {
    throw new Error(
      "The setting MARKETING_ACCOUNT_DAILY_CAP must be a whole number, or the word none. Fix it.",
    );
  }
  const reservedSlots = reserved === "" ? 0 : Number(reserved);
  const accountCap = cap === "" || cap === "none" ? null : Number(cap);
  if (
    !Number.isSafeInteger(reservedSlots) ||
    (accountCap !== null && !Number.isSafeInteger(accountCap))
  ) {
    throw new Error("A number in the marketing share settings is too big. Fix it.");
  }
  return { marketingReservedSlots: reservedSlots, marketingAccountDailyCap: accountCap };
}
