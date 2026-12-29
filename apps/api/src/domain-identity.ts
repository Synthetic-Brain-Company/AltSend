import type {
  DomainIdentityClient,
  DomainIdentityFailure,
  DomainIdentityState,
} from "@altsend/core";
import {
  createEmailIdentity,
  deleteEmailIdentity,
  type FetchLike,
  getEmailIdentity,
  type IdentityError,
  type IdentityInfo,
  type SesConfig,
} from "@altsend/email";

// The settings that the domain routes need to talk to SES (D-099). They have the same names as the
// settings of the queue Worker (D-032), and the same values. A missing setting must not stop the
// other routes of the API, so they are read only when a domain route calls SES, and a missing or
// bad one gives "unavailable" with no detail. The three AWS values are secrets. Nothing here ever
// shows a value.
export type DomainIdentitySettings = {
  SES_REGION?: string | undefined;
  SES_ACCESS_KEY_ID?: string | undefined;
  SES_SECRET_ACCESS_KEY?: string | undefined;
  SES_SESSION_TOKEN?: string | undefined;
  SES_CONFIGURATION_SET?: string | undefined;
};

// Reads the SES settings. Gives undefined when a required one is missing or empty.
export function readDomainIdentityConfig(settings: DomainIdentitySettings): SesConfig | undefined {
  const { SES_REGION: region, SES_ACCESS_KEY_ID: id, SES_SECRET_ACCESS_KEY: secret } = settings;
  const set = settings.SES_CONFIGURATION_SET;
  if (!region || !id || !secret || !set) return undefined;
  const config: SesConfig = {
    region,
    accessKeyId: id,
    secretAccessKey: secret,
    configurationSetName: set,
  };
  const token = settings.SES_SESSION_TOKEN;
  if (token !== undefined && token !== "") config.sessionToken = token;
  return config;
}

// Where SES stands, in our three words. A domain can send only when SES lets it send AND all three
// DKIM records passed. `failed` is final until the owner fixes DNS and asks again.
export function stateOf(identity: IdentityInfo): DomainIdentityState["state"] {
  if (identity.dkimStatus === "FAILED") return "failed";
  if (identity.dkimStatus === "SUCCESS" && identity.verifiedForSending) return "verified";
  return "pending";
}

function reasonOf(error: IdentityError): DomainIdentityFailure {
  if (error.code === "ses_exists") return "exists";
  if (error.code === "ses_not_found") return "not_found";
  return "unavailable";
}

export function createDomainIdentityClient(
  settings: DomainIdentitySettings,
  fetchImpl?: FetchLike,
): DomainIdentityClient {
  const config = readDomainIdentityConfig(settings);
  const unavailable = { ok: false as const, reason: "unavailable" as const };
  const read = (info: IdentityInfo) => ({
    ok: true as const,
    identity: { state: stateOf(info), dkimTokens: info.dkimTokens },
  });
  return {
    async create(domain) {
      if (!config) return unavailable;
      const result = await createEmailIdentity(config, domain, fetchImpl);
      return result.ok ? read(result.identity) : { ok: false, reason: reasonOf(result.error) };
    },
    async get(domain) {
      if (!config) return unavailable;
      const result = await getEmailIdentity(config, domain, fetchImpl);
      return result.ok ? read(result.identity) : { ok: false, reason: reasonOf(result.error) };
    },
    async remove(domain) {
      if (!config) return unavailable;
      const result = await deleteEmailIdentity(config, domain, fetchImpl);
      return result.ok ? { ok: true } : { ok: false, reason: reasonOf(result.error) };
    },
  };
}
