// The settings the API Worker reads. None has a default: a missing or bad one makes the Worker
// answer "not set up" and do nothing else (D-035). An error names the setting. It never shows
// the value.
export type ApiSettings = {
  MAX_REQUEST_BYTES?: string | undefined;
};

export type ApiConfig = { maxRequestBytes: number };

export function readApiSettings(settings: ApiSettings): ApiConfig {
  const value = settings.MAX_REQUEST_BYTES;
  if (value === undefined || value === "") {
    throw new Error(
      "The setting MAX_REQUEST_BYTES is not set. Set it in the Cloudflare settings and retry.",
    );
  }
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error(
      "The setting MAX_REQUEST_BYTES must be a whole number of bytes above 0, such as 1048576. Fix it.",
    );
  }
  return { maxRequestBytes: number };
}
