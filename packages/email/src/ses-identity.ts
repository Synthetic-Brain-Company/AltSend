import { AwsClient } from "aws4fetch";
import { type FetchLike, REGION, readErrorType, type SesConfig } from "./ses.js";

// Sending domains in SES (D-099). Three calls: make a domain identity, read where it stands, and
// remove it. Each makes one request and never retries on its own, and a retry is safe because all
// three can be repeated. This file only speaks to SES. It does not check who may call it, and it
// never logs. No error holds a key, a token or SES's own message text.

// How far SES got with the DKIM check of the domain. SES checks the three DNS records of the
// domain by itself, and `SUCCESS` means that all three are in place.
export type IdentityDkimStatus =
  "PENDING" | "SUCCESS" | "FAILED" | "TEMPORARY_FAILURE" | "NOT_STARTED";

export type IdentityInfo = {
  // The three DKIM tokens. For each token, the domain owner adds one CNAME record in DNS.
  dkimTokens: string[];
  dkimStatus: IdentityDkimStatus;
  // True when SES lets the domain send mail.
  verifiedForSending: boolean;
};

// Where SES stands, in our three words (D-099). A domain can send only when SES lets it send AND
// all three DKIM records passed. `failed` is final until the owner fixes DNS and asks again. The
// API and the background check use this one function, so they always agree.
export function identityState(identity: IdentityInfo): "verified" | "pending" | "failed" {
  if (identity.dkimStatus === "FAILED") return "failed";
  if (identity.dkimStatus === "SUCCESS" && identity.verifiedForSending) return "verified";
  return "pending";
}

export type IdentityErrorCode =
  | "ses_invalid_request"
  | "ses_auth"
  | "ses_throttled"
  | "ses_unavailable"
  | "ses_network"
  | "ses_bad_response"
  // SES already has this domain identity.
  | "ses_exists"
  // SES has no identity for this domain.
  | "ses_not_found"
  // SES refused for another reason, for example a limit on identities.
  | "ses_rejected";

export type IdentityError = {
  code: IdentityErrorCode;
  message: string;
  retryable: boolean;
  httpStatus?: number;
  // The error name SES gave, for example AlreadyExistsException. It holds no personal data.
  errorType?: string;
};

export type IdentityResult =
  { ok: true; identity: IdentityInfo } | { ok: false; error: IdentityError };
export type IdentityDeleteResult = { ok: true } | { ok: false; error: IdentityError };

const DEFAULT_TIMEOUT_MS = 10_000;
// A domain name as we store it: lower case labels of letters, digits and hyphens. Anything else
// never reaches the URL.
const DOMAIN_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const THROTTLE_TYPES = new Set(["TooManyRequestsException", "ThrottlingException"]);
const AUTH_TYPES = new Set([
  "UnrecognizedClientException",
  "InvalidSignatureException",
  "ExpiredTokenException",
  "AccessDeniedException",
  "IncompleteSignature",
  "MissingAuthenticationToken",
]);
const DKIM_STATUSES: readonly string[] = [
  "PENDING",
  "SUCCESS",
  "FAILED",
  "TEMPORARY_FAILURE",
  "NOT_STARTED",
];
const TOKEN = /^[a-z0-9]{1,64}$/;

function error(
  code: IdentityErrorCode,
  message: string,
  retryable: boolean,
  extra: { httpStatus?: number; errorType?: string } = {},
): { ok: false; error: IdentityError } {
  const result: IdentityError = { code, message, retryable };
  if (extra.httpStatus !== undefined) result.httpStatus = extra.httpStatus;
  if (extra.errorType !== undefined) result.errorType = extra.errorType;
  return { ok: false, error: result };
}

// Reads the answer of SES about one identity. SES gives the tokens and the two states in one shape
// for make and for read.
async function readIdentity(response: Response): Promise<IdentityResult> {
  const bad = () =>
    error("ses_bad_response", "SES answered with something we could not read.", false, {
      httpStatus: response.status,
    });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return bad();
  }
  if (typeof body !== "object" || body === null) return bad();
  const record = body as Record<string, unknown>;
  const dkim = record.DkimAttributes;
  if (typeof dkim !== "object" || dkim === null) return bad();
  const { Tokens: tokens, Status: status } = dkim as Record<string, unknown>;
  if (!Array.isArray(tokens) || !tokens.every((t) => typeof t === "string" && TOKEN.test(t))) {
    return bad();
  }
  if (typeof status !== "string" || !DKIM_STATUSES.includes(status)) return bad();
  return {
    ok: true,
    identity: {
      dkimTokens: tokens as string[],
      dkimStatus: status as IdentityDkimStatus,
      verifiedForSending: record.VerifiedForSendingStatus === true,
    },
  };
}

async function failed(response: Response): Promise<{ ok: false; error: IdentityError }> {
  const httpStatus = response.status;
  const errorType = await readErrorType(response);
  const extra = { httpStatus, ...(errorType === undefined ? {} : { errorType }) };
  if (errorType === "AlreadyExistsException") {
    return error("ses_exists", "SES already has this domain.", false, extra);
  }
  if (errorType === "NotFoundException" || httpStatus === 404) {
    return error("ses_not_found", "SES does not know this domain.", false, extra);
  }
  if (httpStatus === 429 || (errorType !== undefined && THROTTLE_TYPES.has(errorType))) {
    return error("ses_throttled", "SES is slowing us down. Try again later.", true, extra);
  }
  if (httpStatus === 401 || httpStatus === 403 || (errorType && AUTH_TYPES.has(errorType))) {
    return error(
      "ses_auth",
      "SES did not accept our credentials. Check the settings.",
      false,
      extra,
    );
  }
  if (httpStatus >= 500) {
    return error("ses_unavailable", "SES had a problem. Try again later.", true, extra);
  }
  if (errorType === "BadRequestException" || errorType === "ValidationException") {
    return error("ses_invalid_request", "SES did not accept this request.", false, extra);
  }
  return error("ses_rejected", "SES refused this request.", false, extra);
}

// One signed request. `body` is a JSON text, or undefined for a call without a body.
async function call(
  config: SesConfig,
  method: "POST" | "GET" | "DELETE",
  path: string,
  body: string | undefined,
  fetchImpl: FetchLike,
): Promise<Response | { ok: false; error: IdentityError }> {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "ses",
    region: config.region,
    ...(config.sessionToken === undefined ? {} : { sessionToken: config.sessionToken }),
  });
  try {
    // sign() builds the signed request. We do not use client.fetch(), which retries by itself.
    const signed = await client.sign(`https://email.${config.region}.amazonaws.com${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    return await fetchImpl(signed);
  } catch {
    return error("ses_network", "We could not reach SES. Try again later.", true);
  }
}

function checkInput(config: SesConfig, domain: string) {
  if (!REGION.test(config.region)) {
    return error("ses_invalid_request", "The SES region is not valid. Check the settings.", false);
  }
  if (!DOMAIN_NAME.test(domain)) {
    return error("ses_invalid_request", "The domain name is not valid.", false);
  }
  return null;
}

// Makes a domain identity with Easy DKIM. SES answers with the three DKIM tokens. If the identity
// has events (bounces and complaints) it sends them through our configuration set.
export async function createEmailIdentity(
  config: SesConfig,
  domain: string,
  fetchImpl: FetchLike = (request) => fetch(request),
): Promise<IdentityResult> {
  const bad = checkInput(config, domain);
  if (bad) return bad;
  const payload: Record<string, unknown> = { EmailIdentity: domain };
  if (config.configurationSetName !== undefined) {
    payload.ConfigurationSetName = config.configurationSetName;
  }
  const response = await call(
    config,
    "POST",
    "/v2/email/identities",
    JSON.stringify(payload),
    fetchImpl,
  );
  if (!(response instanceof Response)) return response;
  return response.ok ? readIdentity(response) : failed(response);
}

// Reads where one domain identity stands, with its tokens.
export async function getEmailIdentity(
  config: SesConfig,
  domain: string,
  fetchImpl: FetchLike = (request) => fetch(request),
): Promise<IdentityResult> {
  const bad = checkInput(config, domain);
  if (bad) return bad;
  const response = await call(
    config,
    "GET",
    `/v2/email/identities/${domain}`,
    undefined,
    fetchImpl,
  );
  if (!(response instanceof Response)) return response;
  return response.ok ? readIdentity(response) : failed(response);
}

// Removes a domain identity. A domain that SES does not know is the same as removed, so the
// answer is ok and the call can be repeated.
export async function deleteEmailIdentity(
  config: SesConfig,
  domain: string,
  fetchImpl: FetchLike = (request) => fetch(request),
): Promise<IdentityDeleteResult> {
  const bad = checkInput(config, domain);
  if (bad) return bad;
  const response = await call(
    config,
    "DELETE",
    `/v2/email/identities/${domain}`,
    undefined,
    fetchImpl,
  );
  if (!(response instanceof Response)) return response;
  if (response.ok) return { ok: true };
  const result = await failed(response);
  return result.error.code === "ses_not_found" ? { ok: true } : result;
}
