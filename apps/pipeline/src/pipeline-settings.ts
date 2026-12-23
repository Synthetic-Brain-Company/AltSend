import type { DeliverMessageConfig } from "@altsend/core";
import type { SesConfig } from "@altsend/email";

// The settings the queue Worker reads. Cloudflare gives every setting as text.
// None has a default. A missing or bad setting makes the Worker throw before it reads a
// message, so the queue tries the batch again later and nothing is claimed or sent (D-032).
// The three AWS values are secrets. An error here names the setting and never shows a value.
export type PipelineSettings = {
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
