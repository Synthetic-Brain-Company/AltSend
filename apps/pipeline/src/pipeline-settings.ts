import type { DeliverMessageConfig } from "@altsend/core";
import type { SesConfig } from "@altsend/email";

// The settings the queue Worker reads. Cloudflare gives every setting as text.
// None has a default. A missing or bad setting makes the Worker throw before it reads a
// message, so the queue tries the batch again later and nothing is claimed or sent (D-032).
// The three AWS values are secrets. An error here names the setting and never shows a value.
export type PipelineSettings = {
  // `test` switches on the test outbox (D-143): emails are saved and not sent to SES, and no SES
  // setting is needed. Only the exact text `test` does it. No committed Worker config sets this, and
  // a scan test checks it. Left out or any other value, the Worker sends through SES.
  ENV?: string;
  SES_REGION?: string;
  SES_ACCESS_KEY_ID?: string;
  SES_SECRET_ACCESS_KEY?: string;
  // Only for temporary AWS credentials.
  SES_SESSION_TOKEN?: string;
  // Delivery events (bounces, complaints) reach us through this set, so it is required.
  // An email sent without it would leave no bounce or complaint on record.
  SES_CONFIGURATION_SET?: string;
  // Seconds are not used: both waits are in milliseconds, as whole numbers above 0.
  PAUSED_RETRY_AFTER_MS?: string;
  SES_RETRY_AFTER_MS?: string;
  // SES error names that say the whole sending account cannot send, separated by commas, for
  // example `AccountSuspendedException,SendingPausedException` (D-018 item 7, D-053). Only the
  // queue Worker reads it. When SES answers with one of them, the stream is paused and the email is
  // held. The list can grow without a code change.
  SES_BLOCK_ERROR_TYPES?: string;
  // The sweep (D-036). A message is stale when no job has reached it for this long, in
  // milliseconds. It must be larger than both waits above (see `readSweepConfig`).
  SWEEP_MIN_AGE_MS?: string;
  // The most messages one sweep run puts back on the queue.
  SWEEP_BATCH_SIZE?: string;
  // How long a claimed message may stay `queued` before the sweep fails it with
  // `outcome_unknown`, in milliseconds (D-036).
  STUCK_CLAIM_MIN_AGE_MS?: string;
  // The auto-pause job (D-049). It looks at each stream that had new mail, a hard bounce or a
  // complaint within this time, in milliseconds. It must be longer than the time between runs.
  AUTO_PAUSE_LOOKBACK_MS?: string;
  // The body cleanup job (D-109). The days that Alt Send keeps the body of an email that ended. It
  // is optional: when it is not set, no body is ever deleted. When it is set, the batch size below
  // is required too.
  BODY_RETENTION_DAYS?: string;
  // The most bodies one cleanup run deletes. The words cleanup below uses it too.
  BODY_CLEANUP_BATCH_SIZE?: string;
  // The words cleanup job (D-128). The days that Alt Send keeps the words of a marketing send that
  // ended. It is optional: when it is not set, no words are ever deleted. When it is set,
  // `BODY_CLEANUP_BATCH_SIZE` is required too.
  MARKETING_WORDS_RETENTION_DAYS?: string;
  // The sign-in clean-up job (D-154). The days that old sign-in rows stay after they ended:
  // sessions that ran out, rate limit counts, links that ran out, and invites that finished. They
  // hold network addresses and email addresses. It is optional: when it is not set, nothing is
  // deleted. When it is set, `BODY_CLEANUP_BATCH_SIZE` is required too.
  SIGN_IN_RETENTION_DAYS?: string;
  // The approval expiry job (D-114). The hours that a request may wait for a decision, or stay
  // approved and unused, before it ends as `expired`. It is optional: when it is not set, no
  // request ever expires.
  APPROVAL_TTL_HOURS?: string;
  // The domain check job (D-122). The hours that a new domain is checked in SES, counted from when
  // it was added. It is optional: when it is not set, a domain is checked only when a key calls
  // `POST /v1/domains/{id}/verify`. When it is set, the batch size below is required too, and the
  // SES settings above must be set.
  DOMAIN_CHECK_MAX_AGE_HOURS?: string;
  // The most domains one run asks SES about.
  DOMAIN_CHECK_BATCH_SIZE?: string;
  // The scheduled send job (D-127). The hours that a send may start after its time. A send that
  // waited longer is not started: its approval ends, and a person must approve it again. It is
  // optional: when it is not set, the job is off and no scheduled send ever starts. When it is
  // set, the batch size below is required too.
  SCHEDULED_SEND_MAX_LATE_HOURS?: string;
  // The most scheduled sends one run looks at.
  SCHEDULED_SEND_BATCH_SIZE?: string;
  // The marketing ceiling (D-131): the most marketing emails one person gets in a calendar month
  // (UTC). It is optional: when it is not set, there is no ceiling. The scheduled send job reads
  // it. A bad value stops that job before it starts anything.
  MARKETING_CEILING_PER_MONTH?: string;
  // The soft-bounce rule (D-135): how many soft bounces in a row, within how many days, block an
  // address for marketing mail. Both are optional, and both must be set to turn the rule on. The
  // SES news job reads them. A bad value turns the rule off for that batch and is counted in the
  // log, because a bad setting must never hold back a hard bounce or a complaint.
  SOFT_BOUNCE_LIMIT?: string;
  SOFT_BOUNCE_WINDOW_DAYS?: string;
  // The pause alert job (D-148). The address that the alert email comes from, on a domain that SES
  // may send from. It is optional: when it is not set, the job is off and nobody is told. When it
  // is set, `PAUSE_ALERT_BATCH_SIZE` is required too, and the SES settings above must be set.
  PAUSE_ALERT_FROM?: string;
  // The most pauses one run tells.
  PAUSE_ALERT_BATCH_SIZE?: string;
  // Optional. The name people see, for example the name of the service.
  PAUSE_ALERT_FROM_NAME?: string;
  // Optional. The address of the dashboard, as https. It goes in the email as a link.
  PAUSE_ALERT_DASHBOARD_URL?: string;
};

type SettingName = keyof PipelineSettings;

const WHOLE_NUMBER = /^\d+$/;
// The same shape the SES client accepts. A bad region would make every email fail for good
// with `ses_invalid_request`, so it is refused here, before any message is claimed.
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

function required(settings: PipelineSettings, name: SettingName): string {
  const value = settings[name];
  if (value === undefined || value === "") {
    throw new Error(`The setting ${name} is not set. Set it in the Cloudflare settings and retry.`);
  }
  return value;
}

function wholeNumber(settings: PipelineSettings, name: SettingName): number {
  const value = required(settings, name);
  const number = Number(value);
  if (!WHOLE_NUMBER.test(value) || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error(
      `The setting ${name} must be a whole number of milliseconds above 0, such as 60000. Fix it.`,
    );
  }
  return number;
}

export function readSesConfig(settings: PipelineSettings): SesConfig {
  const region = required(settings, "SES_REGION");
  if (!REGION.test(region)) {
    throw new Error("The setting SES_REGION is not a valid AWS region, such as us-east-1. Fix it.");
  }
  const config: SesConfig = {
    region,
    accessKeyId: required(settings, "SES_ACCESS_KEY_ID"),
    secretAccessKey: required(settings, "SES_SECRET_ACCESS_KEY"),
    configurationSetName: required(settings, "SES_CONFIGURATION_SET"),
  };
  // An empty token is the same as no token.
  const token = settings.SES_SESSION_TOKEN;
  if (token !== undefined && token !== "") config.sessionToken = token;
  return config;
}

export function readDeliverConfig(settings: PipelineSettings): DeliverMessageConfig {
  return {
    pausedRetryAfterMs: wholeNumber(settings, "PAUSED_RETRY_AFTER_MS"),
    sesRetryAfterMs: wholeNumber(settings, "SES_RETRY_AFTER_MS"),
  };
}

// The SES error names that stop a stream (D-053). Only the queue Worker needs this, so it is read
// apart from `readDeliverConfig`: a missing value must not stop the sweep or the auto-pause job.
// It is required, so that a forgotten setting is found at the first batch and not in an incident.
// An error names the setting and never shows a value.
const ERROR_TYPE_NAME = /^[A-Za-z]{1,80}$/;

export function readSesBlockErrorTypes(settings: PipelineSettings): string[] {
  const names = required(settings, "SES_BLOCK_ERROR_TYPES")
    .split(",")
    .map((name) => name.trim());
  if (names.some((name) => !ERROR_TYPE_NAME.test(name))) {
    throw new Error(
      "The setting SES_BLOCK_ERROR_TYPES must be plain error names separated by commas, such as AccountSuspendedException,SendingPausedException. Fix it.",
    );
  }
  return [...new Set(names)];
}

export type SweepConfig = { minAgeMs: number; batchSize: number; stuckClaimMinAgeMs: number };

// The sweep puts a job back for a message that no job has reached for `minAgeMs`. A held job
// puts itself back every `PAUSED_RETRY_AFTER_MS` or `SES_RETRY_AFTER_MS`. If `minAgeMs` were not
// larger than both, the sweep would add a second job for every held message, and each of those
// would be held and put back again, so the jobs would multiply. So the setting is refused
// unless it is larger than both waits.
export function readSweepConfig(settings: PipelineSettings): SweepConfig {
  const { pausedRetryAfterMs, sesRetryAfterMs } = readDeliverConfig(settings);
  const minAgeMs = wholeNumber(settings, "SWEEP_MIN_AGE_MS");
  if (minAgeMs <= Math.max(pausedRetryAfterMs, sesRetryAfterMs)) {
    throw new Error(
      "The setting SWEEP_MIN_AGE_MS must be larger than PAUSED_RETRY_AFTER_MS and SES_RETRY_AFTER_MS. Raise it.",
    );
  }
  return {
    minAgeMs,
    batchSize: wholeNumber(settings, "SWEEP_BATCH_SIZE"),
    stuckClaimMinAgeMs: wholeNumber(settings, "STUCK_CLAIM_MIN_AGE_MS"),
  };
}

export type AutoPauseJobConfig = { lookbackMs: number };

// The job looks back this far at each run, so a stream is never missed between two runs, and a run
// that fails or starts late is covered by the next one. Checking a stream twice is safe, so a
// long time costs only some extra reads. The time between runs is the cron in `wrangler.jsonc`,
// which the Worker cannot read, so this only checks that the number is a whole number above 0.
// The rules (rates and sample sizes) are not settings. They are in `packages/safeguards` (D-049).
export function readAutoPauseJobConfig(settings: PipelineSettings): AutoPauseJobConfig {
  return { lookbackMs: wholeNumber(settings, "AUTO_PAUSE_LOOKBACK_MS") };
}

export type ApprovalExpiryConfig = { ttlMs: number };

const MS_PER_HOUR = 60 * 60 * 1000;

// The approval expiry (D-114) is off until `APPROVAL_TTL_HOURS` is set, so a deploy never ends a
// request by surprise. When it is set, it must be a whole number of hours above 0. A bad value
// throws before the database is opened. An error names the setting and never shows a value.
export function readApprovalExpiryConfig(settings: PipelineSettings): ApprovalExpiryConfig | null {
  const hours = settings.APPROVAL_TTL_HOURS;
  if (hours === undefined || hours === "") return null;
  const count = Number(hours);
  if (!WHOLE_NUMBER.test(hours) || !Number.isSafeInteger(count) || count <= 0) {
    throw new Error(
      "The setting APPROVAL_TTL_HOURS must be a whole number of hours above 0, such as 168. Fix it, or remove it so requests never expire.",
    );
  }
  const ttlMs = count * MS_PER_HOUR;
  if (!Number.isSafeInteger(ttlMs)) {
    throw new Error("The setting APPROVAL_TTL_HOURS is too big. Use a smaller number of hours.");
  }
  return { ttlMs };
}

export type BodyCleanupConfig = { retentionMs: number; batchSize: number };

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// The body cleanup (D-109) is off until `BODY_RETENTION_DAYS` is set, so a deploy never deletes
// anything by surprise. When it is set, it must be a whole number of days above 0, and the batch
// size must be set too. A bad value throws before the database is opened. An error names the
// setting and never shows a value.
export function readBodyCleanupConfig(settings: PipelineSettings): BodyCleanupConfig | null {
  const days = settings.BODY_RETENTION_DAYS;
  if (days === undefined || days === "") return null;
  const count = Number(days);
  if (!WHOLE_NUMBER.test(days) || !Number.isSafeInteger(count) || count <= 0) {
    throw new Error(
      "The setting BODY_RETENTION_DAYS must be a whole number of days above 0, such as 30. Fix it, or remove it to keep every body.",
    );
  }
  const retentionMs = count * MS_PER_DAY;
  if (!Number.isSafeInteger(retentionMs)) {
    throw new Error("The setting BODY_RETENTION_DAYS is too big. Use a smaller number of days.");
  }
  return { retentionMs, batchSize: wholeNumber(settings, "BODY_CLEANUP_BATCH_SIZE") };
}

// The words cleanup (D-128) is off until `MARKETING_WORDS_RETENTION_DAYS` is set, so a deploy never
// deletes anything by surprise. It follows the rules of the body cleanup: a whole number of days
// above 0, and the batch size must be set too. A bad value throws before the database is opened.
// An error names the setting and never shows a value.
export function readWordsCleanupConfig(settings: PipelineSettings): BodyCleanupConfig | null {
  const days = settings.MARKETING_WORDS_RETENTION_DAYS;
  if (days === undefined || days === "") return null;
  const count = Number(days);
  if (!WHOLE_NUMBER.test(days) || !Number.isSafeInteger(count) || count <= 0) {
    throw new Error(
      "The setting MARKETING_WORDS_RETENTION_DAYS must be a whole number of days above 0, such as 90. Fix it, or remove it to keep every word.",
    );
  }
  const retentionMs = count * MS_PER_DAY;
  if (!Number.isSafeInteger(retentionMs)) {
    throw new Error(
      "The setting MARKETING_WORDS_RETENTION_DAYS is too big. Use a smaller number of days.",
    );
  }
  return { retentionMs, batchSize: wholeNumber(settings, "BODY_CLEANUP_BATCH_SIZE") };
}

// The sign-in clean-up (D-154) is off until `SIGN_IN_RETENTION_DAYS` is set, so a deploy never
// deletes anything by surprise. It follows the rules of the body cleanup: a whole number of days
// above 0, and the batch size must be set too. A bad value throws before the database is opened.
// An error names the setting and never shows a value.
export function readSignInCleanupConfig(settings: PipelineSettings): BodyCleanupConfig | null {
  const days = settings.SIGN_IN_RETENTION_DAYS;
  if (days === undefined || days === "") return null;
  const count = Number(days);
  if (!WHOLE_NUMBER.test(days) || !Number.isSafeInteger(count) || count <= 0) {
    throw new Error(
      "The setting SIGN_IN_RETENTION_DAYS must be a whole number of days above 0, such as 30. Fix it, or remove it to keep every old sign-in row.",
    );
  }
  const retentionMs = count * MS_PER_DAY;
  if (!Number.isSafeInteger(retentionMs)) {
    throw new Error("The setting SIGN_IN_RETENTION_DAYS is too big. Use a smaller number of days.");
  }
  return { retentionMs, batchSize: wholeNumber(settings, "BODY_CLEANUP_BATCH_SIZE") };
}

export type DomainCheckConfig = { maxAgeMs: number; batchSize: number };

// The domain check (D-122) is off until `DOMAIN_CHECK_MAX_AGE_HOURS` is set, so a deploy never
// starts to call SES by surprise. When it is set, it must be a whole number of hours above 0 (such
// as 168, one week), and the batch size must be set too. A bad value throws before the database is
// opened. An error names the setting and never shows a value.
export function readDomainCheckConfig(settings: PipelineSettings): DomainCheckConfig | null {
  const hours = settings.DOMAIN_CHECK_MAX_AGE_HOURS;
  if (hours === undefined || hours === "") return null;
  const count = Number(hours);
  if (!WHOLE_NUMBER.test(hours) || !Number.isSafeInteger(count) || count <= 0) {
    throw new Error(
      "The setting DOMAIN_CHECK_MAX_AGE_HOURS must be a whole number of hours above 0, such as 168. Fix it, or remove it to check a domain only when a key asks.",
    );
  }
  const maxAgeMs = count * MS_PER_HOUR;
  if (!Number.isSafeInteger(maxAgeMs)) {
    throw new Error(
      "The setting DOMAIN_CHECK_MAX_AGE_HOURS is too big. Use a smaller number of hours.",
    );
  }
  return { maxAgeMs, batchSize: wholeNumber(settings, "DOMAIN_CHECK_BATCH_SIZE") };
}

export type ScheduledSendConfig = { maxLateMs: number; batchSize: number };

// The scheduled send job (D-127) is off until `SCHEDULED_SEND_MAX_LATE_HOURS` is set, so a deploy
// never starts to send marketing mail by surprise. When it is set, it must be a whole number of
// hours above 0 (such as 24), and the batch size must be set too. A bad value throws before the
// database is opened. An error names the setting and never shows a value.
export function readScheduledSendConfig(settings: PipelineSettings): ScheduledSendConfig | null {
  const hours = settings.SCHEDULED_SEND_MAX_LATE_HOURS;
  if (hours === undefined || hours === "") return null;
  const count = Number(hours);
  if (!WHOLE_NUMBER.test(hours) || !Number.isSafeInteger(count) || count <= 0) {
    throw new Error(
      "The setting SCHEDULED_SEND_MAX_LATE_HOURS must be a whole number of hours above 0, such as 24. Fix it, or remove it to keep scheduled sends off.",
    );
  }
  const maxLateMs = count * MS_PER_HOUR;
  if (!Number.isSafeInteger(maxLateMs)) {
    throw new Error(
      "The setting SCHEDULED_SEND_MAX_LATE_HOURS is too big. Use a smaller number of hours.",
    );
  }
  return { maxLateMs, batchSize: wholeNumber(settings, "SCHEDULED_SEND_BATCH_SIZE") };
}

export type PauseAlertSettings = {
  from: string;
  fromName?: string | undefined;
  dashboardUrl?: string | undefined;
  limit: number;
};

// A plain address: no name, no angle brackets, no spaces. The mail builder checks it again.
const PLAIN_ADDRESS = /^[^\s<>()[\],;:"\\@]+@[^\s<>()[\],;:"\\@]+\.[^\s<>()[\],;:"\\@]+$/;

// The pause alert job (D-148) is off until `PAUSE_ALERT_FROM` is set, so a deploy never starts to
// send email by surprise. When it is set, it must be a plain address, and the batch size must be
// set too. The name and the dashboard address are optional. The dashboard address must be https.
// A bad value throws before the database is opened. An error names the setting and never shows a
// value.
export function readPauseAlertConfig(settings: PipelineSettings): PauseAlertSettings | null {
  const from = settings.PAUSE_ALERT_FROM;
  if (from === undefined || from === "") return null;
  if (!PLAIN_ADDRESS.test(from)) {
    throw new Error(
      "The setting PAUSE_ALERT_FROM must be one plain email address, such as alerts@example.com. Fix it, or remove it to keep the pause alert off.",
    );
  }
  const config: PauseAlertSettings = {
    from,
    limit: wholeNumber(settings, "PAUSE_ALERT_BATCH_SIZE"),
  };
  const name = settings.PAUSE_ALERT_FROM_NAME;
  if (name !== undefined && name !== "") config.fromName = name;
  const url = settings.PAUSE_ALERT_DASHBOARD_URL;
  if (url !== undefined && url !== "") {
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (parsed === null || parsed.protocol !== "https:" || /\s/.test(url)) {
      throw new Error(
        "The setting PAUSE_ALERT_DASHBOARD_URL must be a web address that starts with https://. Fix it, or remove it to send the alert with no link.",
      );
    }
    config.dashboardUrl = url;
  }
  return config;
}
