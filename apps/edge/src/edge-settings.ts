// The settings the edge Worker reads. None has a default: a missing or bad one makes the Worker
// answer "not set up" and take no news at all (D-037). An error names the setting. It never shows
// the value.
export type EdgeSettings = {
  // The key that EventBridge sends in the `x-api-key` header. A secret.
  SES_EVENTS_SECRET?: string | undefined;
  // The biggest request body the Worker reads, in bytes.
  SES_EVENTS_MAX_BYTES?: string | undefined;
};

export type EdgeConfig = { secret: string; maxBytes: number };

export function readEdgeSettings(settings: EdgeSettings): EdgeConfig {
  const secret = settings.SES_EVENTS_SECRET;
  if (secret === undefined || secret.trim() === "") {
    throw new Error(
      "The setting SES_EVENTS_SECRET is not set. Set it in the Cloudflare settings and retry.",
    );
  }
  const value = settings.SES_EVENTS_MAX_BYTES;
  if (value === undefined || value === "") {
    throw new Error(
      "The setting SES_EVENTS_MAX_BYTES is not set. Set it in the Cloudflare settings and retry.",
    );
  }
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error(
      "The setting SES_EVENTS_MAX_BYTES must be a whole number of bytes above 0, such as 262144. Fix it.",
    );
  }
  return { secret, maxBytes: number };
}
