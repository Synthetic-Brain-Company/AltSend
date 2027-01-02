// The settings of sign-in (D-139). They come from the environment of the Worker. Nothing here is
// written in the code: no domain, no name and no secret.
export type AuthSettings = {
  // Signs and checks the cookies. At least `MIN_SECRET_LENGTH` characters. Never log it.
  BETTER_AUTH_SECRET?: string | undefined;
  // The public address of the API, for example `https://api.example.com`. Sign-in cookies are for
  // this host.
  AUTH_BASE_URL?: string | undefined;
  // The web addresses that may call the sign-in routes and the person routes of `/v1` from a
  // browser, separated by commas, for example `https://app.example.com`. The address of the API
  // is always allowed. Optional.
  AUTH_TRUSTED_ORIGINS?: string | undefined;
  // `true` makes a new person confirm their email address before they can sign in (D-152). It
  // needs system mail. Anything else, or not set, leaves the check off.
  AUTH_REQUIRE_EMAIL_CHECK?: string | undefined;
  // Who may sign up (D-154). `open` lets anyone make an account, and it is the default. `invite_only`
  // lets only a person with an open invite for their address (D-153).
  AUTH_SIGN_UP?: string | undefined;
};

export type AuthConfig = {
  secret: string;
  baseUrl: string;
  // Full origins (scheme, host and port, no path). The origin of `baseUrl` is the first one.
  trustedOrigins: string[];
  // A new person must confirm their email address before they can sign in (D-152).
  requireEmailCheck?: boolean;
  // Only a person with an open invite may sign up (D-154). The field is there only when it is on.
  inviteOnlySignUp?: boolean;
};

export type ReadAuthSettingsResult =
  { ok: true; config: AuthConfig } | { ok: false; reason: string };

export const MIN_SECRET_LENGTH = 32;

function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    // Only an origin: no path, no query, no user name.
    if (url.origin !== value) return null;
    return url.origin;
  } catch {
    return null;
  }
}

const isLocal = (origin: string) => {
  const { hostname } = new URL(origin);
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
};

// Reads and checks the settings. A bad setting gives a reason that names the setting and never
// shows its value, so it is safe to log.
export function readAuthSettings(settings: AuthSettings): ReadAuthSettingsResult {
  const secret = settings.BETTER_AUTH_SECRET;
  if (typeof secret !== "string" || secret.length < MIN_SECRET_LENGTH) {
    return {
      ok: false,
      reason: `The setting BETTER_AUTH_SECRET is missing or shorter than ${MIN_SECRET_LENGTH} characters.`,
    };
  }
  const rawBase = settings.AUTH_BASE_URL;
  const baseUrl = typeof rawBase === "string" ? originOf(rawBase.trim()) : null;
  if (baseUrl === null) {
    return {
      ok: false,
      reason:
        "The setting AUTH_BASE_URL is missing or is not an origin such as https://api.example.com.",
    };
  }
  // Sign-in cookies travel only over a secure connection, except on this machine.
  if (!baseUrl.startsWith("https://") && !isLocal(baseUrl)) {
    return { ok: false, reason: "The setting AUTH_BASE_URL must start with https://." };
  }
  const trusted = [baseUrl];
  const rawOrigins = settings.AUTH_TRUSTED_ORIGINS;
  if (typeof rawOrigins === "string" && rawOrigins.trim() !== "") {
    for (const part of rawOrigins.split(",")) {
      const origin = originOf(part.trim());
      if (origin === null) {
        return {
          ok: false,
          reason:
            "The setting AUTH_TRUSTED_ORIGINS must be origins such as https://app.example.com, separated by commas.",
        };
      }
      if (!origin.startsWith("https://") && !isLocal(origin)) {
        return { ok: false, reason: "The setting AUTH_TRUSTED_ORIGINS must use https://." };
      }
      if (!trusted.includes(origin)) trusted.push(origin);
    }
  }
  const check = settings.AUTH_REQUIRE_EMAIL_CHECK?.trim().toLowerCase();
  if (check !== undefined && check !== "" && check !== "true" && check !== "false") {
    return { ok: false, reason: "The setting AUTH_REQUIRE_EMAIL_CHECK must be true or false." };
  }
  const signUp = settings.AUTH_SIGN_UP?.trim().toLowerCase();
  if (signUp !== undefined && signUp !== "" && signUp !== "open" && signUp !== "invite_only") {
    return { ok: false, reason: "The setting AUTH_SIGN_UP must be open or invite_only." };
  }
  // The fields are there only when they are on, so a setup without them reads as before.
  return {
    ok: true,
    config: {
      secret,
      baseUrl,
      trustedOrigins: trusted,
      ...(check === "true" ? { requireEmailCheck: true } : {}),
      ...(signUp === "invite_only" ? { inviteOnlySignUp: true } : {}),
    },
  };
}
