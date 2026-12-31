import {
  buildUnsubscribeLink,
  checkUnsubscribeSecrets,
  type UnsubscribeConfig,
} from "@altsend/email";

// The settings that only the marketing queue reads (D-106): the secret that signs each
// unsubscribe link, and the address that the links point to. A transactional email needs none of
// them, so a missing one here never stops the transactional queue. None has a default. An error
// names the setting and never shows a value.
//
// The secret must be the same value as on the API Worker, which reads the links when a person
// clicks (D-051). The base address is the tracking host, and the API Worker must answer on it.
export type MarketingSettings = {
  UNSUBSCRIBE_SECRET?: string | undefined;
  // Old secrets that still read links already sent (D-026). Optional. A JSON list of text.
  UNSUBSCRIBE_PREVIOUS_SECRETS?: string | undefined;
  // The tracking host, for example https://links.example.com. It must be https.
  UNSUBSCRIBE_BASE_URL?: string | undefined;
  // Open and click tracking (D-136). `true` adds a one-pixel picture and click links to the HTML of
  // each marketing email. Not set, empty or `false` means no tracking, which is the default. The
  // links use the same host and secret as the unsubscribe link.
  TRACKING_ENABLED?: string | undefined;
};

// Reads TRACKING_ENABLED. Only the words `true` and `false` are accepted, so a typo cannot turn
// tracking on or off in silence. An error names the setting and never shows the value.
export function readTrackingEnabled(
  settings: Pick<MarketingSettings, "TRACKING_ENABLED">,
): boolean {
  const value = settings.TRACKING_ENABLED;
  if (value === undefined || value === "" || value === "false") return false;
  if (value === "true") return true;
  throw new Error(
    "The setting TRACKING_ENABLED must be true or false. Fix it, or remove it to turn tracking off.",
  );
}

const PREVIOUS_HELP =
  'The setting UNSUBSCRIBE_PREVIOUS_SECRETS must be a JSON list of secrets, such as ["first-old-secret"]. Fix it, or leave it empty.';

export async function readMarketingConfig(settings: MarketingSettings): Promise<UnsubscribeConfig> {
  const secret = settings.UNSUBSCRIBE_SECRET;
  if (secret === undefined || secret === "") {
    throw new Error(
      "The setting UNSUBSCRIBE_SECRET is not set. Set it in the Cloudflare settings and retry.",
    );
  }
  const baseUrl = settings.UNSUBSCRIBE_BASE_URL;
  if (baseUrl === undefined || baseUrl === "") {
    throw new Error(
      "The setting UNSUBSCRIBE_BASE_URL is not set. Set it in the Cloudflare settings and retry.",
    );
  }

  let previousSecrets: string[] = [];
  const raw = settings.UNSUBSCRIBE_PREVIOUS_SECRETS;
  if (raw !== undefined && raw !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(PREVIOUS_HELP);
    }
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      throw new Error(PREVIOUS_HELP);
    }
    previousSecrets = parsed;
  }

  const config: UnsubscribeConfig = { secret, previousSecrets, baseUrl };
  // A short secret is a mistake in our own settings. Find it now, not at the first email.
  checkUnsubscribeSecrets(config);
  try {
    await buildUnsubscribeLink(config, "msg_check");
  } catch {
    throw new Error(
      "The setting UNSUBSCRIBE_BASE_URL must start with https:// and have no query, no fragment and no login, such as https://links.example.com. Fix it.",
    );
  }
  return config;
}
