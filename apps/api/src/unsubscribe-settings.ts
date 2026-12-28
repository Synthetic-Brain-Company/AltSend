import { checkUnsubscribeSecrets, type UnsubscribeConfig } from "@altsend/email";

// The settings the unsubscribe route reads (D-051). They are separate from the settings of the rest
// of the API, so a missing setting here never stops `/v1`, and a missing one there never stops an
// unsubscribe. None has a default. An error names the setting. It never shows a value.
//
// Both are secrets. The same values must be set on every Worker that builds or reads links.
export type UnsubscribeSettings = {
  // Signs and reads the link. At least 32 characters (D-024).
  UNSUBSCRIBE_SECRET?: string | undefined;
  // Old secrets that still read links already sent (D-026). Optional. A JSON list of text, for
  // example ["old-secret-one","old-secret-two"].
  UNSUBSCRIBE_PREVIOUS_SECRETS?: string | undefined;
};

const PREVIOUS_HELP =
  'The setting UNSUBSCRIBE_PREVIOUS_SECRETS must be a JSON list of secrets, such as ["first-old-secret"]. Fix it, or leave it empty.';

export function readUnsubscribeSettings(
  settings: UnsubscribeSettings,
): Pick<UnsubscribeConfig, "secret" | "previousSecrets"> {
  const secret = settings.UNSUBSCRIBE_SECRET;
  if (secret === undefined || secret === "") {
    throw new Error(
      "The setting UNSUBSCRIBE_SECRET is not set. Set it in the Cloudflare settings and retry.",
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

  const config = { secret, previousSecrets };
  // A short secret is a mistake in our own settings. Find it now, not at the first click.
  checkUnsubscribeSecrets(config);
  return config;
}
