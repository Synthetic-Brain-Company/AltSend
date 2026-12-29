// The limit of active contacts that the usage route shows (D-104). It is optional: without it the
// route shows no limit. A bad value is a mistake in the settings, so the usage route answers
// "server_misconfigured" and names the setting. It never shows the value. The rest of the API does
// not read this setting, so a bad value stops nothing else. The limit is only a number to show:
// it never holds or blocks an email.
export type UsageSettings = {
  ACTIVE_CONTACTS_LIMIT?: string | undefined;
};

export type UsageConfig = { activeContactsLimit: number | null };

export function readUsageSettings(settings: UsageSettings): UsageConfig {
  const value = settings.ACTIVE_CONTACTS_LIMIT;
  if (value === undefined || value === "") return { activeContactsLimit: null };
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number)) {
    throw new Error(
      "The setting ACTIVE_CONTACTS_LIMIT must be a whole number of contacts, such as 1000. Fix it or remove it.",
    );
  }
  return { activeContactsLimit: number };
}
