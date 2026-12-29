import { AwsClient } from "aws4fetch";

// Sends one raw email through SES v2. It makes one request and never retries on its own,
// because SendEmail is not safe to repeat blindly. The caller (the queue job) decides.
// Every call to SES must come through the rate-limiter Durable Object. This file only
// speaks to SES. It does not enforce limits, check suppressions or write to Postgres.
// It never logs, and no error holds an address, a key or SES's own message text.

export type SesConfig = {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  // Events (bounces, complaints) reach us through this set, so production must set it.
  configurationSetName?: string | undefined;
  // Time allowed for one request.
  timeoutMs?: number | undefined;
};

export type SendRawEmailInput = {
  // The raw email from buildRawMime.
  mime: string;
  // Our message ID. It goes to SES as a tag, so an event can be matched to our row.
  messageId: string;
};

export type SesErrorCode =
  | "ses_invalid_request"
  | "ses_auth"
  | "ses_throttled"
  | "ses_rejected"
  | "ses_unavailable"
  | "ses_network"
  | "ses_bad_response";

export type SesError = {
  code: SesErrorCode;
  message: string;
  // True when sending again later may work.
  retryable: boolean;
  // True when SES may have taken the email even though we got an error.
  // A retry can then send it twice, so the caller must record the attempt first.
  maybeSent: boolean;
  httpStatus?: number;
  // The error name SES gave, for example MessageRejected. It holds no personal data.
  errorType?: string;
};

export type SendRawEmailResult =
  { ok: true; sesMessageId: string } | { ok: false; error: SesError };

export type FetchLike = (request: Request) => Promise<Response>;

export const MESSAGE_ID_TAG = "message_id";
const DEFAULT_TIMEOUT_MS = 10_000;
export const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
const MESSAGE_ID = /^[A-Za-z0-9_]{1,64}$/;
const THROTTLE_TYPES = new Set(["TooManyRequestsException", "ThrottlingException"]);
const AUTH_TYPES = new Set([
  "UnrecognizedClientException",
  "InvalidSignatureException",
  "ExpiredTokenException",
  "AccessDeniedException",
  "IncompleteSignature",
  "MissingAuthenticationToken",
]);

function failure(
  code: SesErrorCode,
  message: string,
  flags: { retryable: boolean; maybeSent: boolean; httpStatus?: number; errorType?: string },
): SendRawEmailResult {
  const error: SesError = { code, message, retryable: flags.retryable, maybeSent: flags.maybeSent };
  if (flags.httpStatus !== undefined) error.httpStatus = flags.httpStatus;
  if (flags.errorType !== undefined) error.errorType = flags.errorType;
  return { ok: false, error };
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// SES names the error in a header ("Name:http://...") or in the body as __type ("ns#Name").
export async function readErrorType(response: Response): Promise<string | undefined> {
  let raw = response.headers.get("x-amzn-ErrorType");
  if (raw === null) {
    try {
      const body: unknown = await response.json();
      if (typeof body === "object" && body !== null) {
        const value =
          (body as Record<string, unknown>).__type ?? (body as Record<string, unknown>).Type;
        if (typeof value === "string") raw = value;
      }
    } catch {
      // The body is not JSON. The status code is enough.
    }
  }
  if (raw === null) return undefined;
  const name = raw.split(":")[0]?.split("#").pop() ?? "";
  // Keep only a plain name. Never pass on free text.
  return /^[A-Za-z]{1,80}$/.test(name) ? name : undefined;
}

export async function sendRawEmail(
  config: SesConfig,
  input: SendRawEmailInput,
  fetchImpl: FetchLike = (request) => fetch(request),
): Promise<SendRawEmailResult> {
  if (!REGION.test(config.region)) {
    return failure("ses_invalid_request", "The SES region is not valid. Check the settings.", {
      retryable: false,
      maybeSent: false,
    });
  }
  if (!MESSAGE_ID.test(input.messageId)) {
    return failure("ses_invalid_request", "The message ID is not valid.", {
      retryable: false,
      maybeSent: false,
    });
  }

  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "ses",
    region: config.region,
    ...(config.sessionToken === undefined ? {} : { sessionToken: config.sessionToken }),
  });

  const payload: Record<string, unknown> = {
    Content: { Raw: { Data: toBase64(input.mime) } },
    EmailTags: [{ Name: MESSAGE_ID_TAG, Value: input.messageId }],
  };
  if (config.configurationSetName !== undefined) {
    payload.ConfigurationSetName = config.configurationSetName;
  }

  let response: Response;
  try {
    // sign() builds the signed request. We do not use client.fetch(), which retries by itself.
    const signed = await client.sign(
      `https://email.${config.region}.amazonaws.com/v2/email/outbound-emails`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      },
    );
    response = await fetchImpl(signed);
  } catch {
    return failure("ses_network", "We could not reach SES. Try again later.", {
      retryable: true,
      maybeSent: true,
    });
  }

  if (response.ok) {
    try {
      const body: unknown = await response.json();
      const id =
        typeof body === "object" && body !== null
          ? (body as Record<string, unknown>).MessageId
          : undefined;
      if (typeof id === "string" && id !== "") return { ok: true, sesMessageId: id };
    } catch {
      // Fall through to the error below.
    }
    return failure("ses_bad_response", "SES answered with something we could not read.", {
      retryable: false,
      maybeSent: true,
      httpStatus: response.status,
    });
  }

  const httpStatus = response.status;
  const errorType = await readErrorType(response);
  const flags = (retryable: boolean) => ({
    retryable,
    maybeSent: false,
    httpStatus,
    ...(errorType === undefined ? {} : { errorType }),
  });

  if (httpStatus === 429 || (errorType !== undefined && THROTTLE_TYPES.has(errorType))) {
    return failure("ses_throttled", "SES is slowing us down. Try again later.", flags(true));
  }
  if (httpStatus === 401 || httpStatus === 403 || (errorType && AUTH_TYPES.has(errorType))) {
    return failure(
      "ses_auth",
      "SES did not accept our credentials. Check the settings.",
      flags(false),
    );
  }
  if (httpStatus >= 500) {
    return failure("ses_unavailable", "SES had a problem. Try again later.", {
      ...flags(true),
      // A server error can come after SES took the email.
      maybeSent: true,
    });
  }
  return failure(
    "ses_rejected",
    "SES refused this email. It will not work if sent again.",
    flags(false),
  );
}
