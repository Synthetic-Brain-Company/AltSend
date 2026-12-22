import { assertSendLimiterConfig, type SendLimiterConfig } from "@altsend/safeguards";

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
};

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
