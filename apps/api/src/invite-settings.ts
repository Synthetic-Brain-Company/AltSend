// The settings of team invites (D-153). Invites are off until `INVITE_ACCEPT_URL` is set, and they
// also need system mail (`readSystemMailSettings`). An error names the setting and never shows a
// value.
export type InviteSettings = {
  // The page of the dashboard where a person accepts an invite, for example
  // `https://app.example.com/accept-invite`. The email link is this address with `?token=...`.
  // https only (http works on localhost). No user name and no fragment.
  INVITE_ACCEPT_URL?: string | undefined;
  // The most invites one account may make in 24 hours (default 20). A whole number from 1 to 1000.
  TEAM_INVITES_PER_DAY?: string | undefined;
};

export type InviteConfig = { acceptUrl: string; perDay: number };

export type ReadInviteSettingsResult =
  { ok: true; config: InviteConfig | null } | { ok: false; reason: string };

export const DEFAULT_INVITES_PER_DAY = 20;
const MAX_INVITES_PER_DAY = 1000;

export function readInviteSettings(settings: InviteSettings): ReadInviteSettingsResult {
  const rawLimit = settings.TEAM_INVITES_PER_DAY?.trim() ?? "";
  let perDay = DEFAULT_INVITES_PER_DAY;
  if (rawLimit !== "") {
    const value = Number(rawLimit);
    if (!/^\d{1,4}$/.test(rawLimit) || value < 1 || value > MAX_INVITES_PER_DAY) {
      return {
        ok: false,
        reason: `The setting TEAM_INVITES_PER_DAY must be a whole number from 1 to ${MAX_INVITES_PER_DAY}.`,
      };
    }
    perDay = value;
  }
  const raw = settings.INVITE_ACCEPT_URL?.trim() ?? "";
  if (raw === "") return { ok: true, config: null };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "The setting INVITE_ACCEPT_URL is not a web address." };
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { ok: false, reason: "The setting INVITE_ACCEPT_URL must start with https://." };
  }
  if (url.username !== "" || url.password !== "" || url.hash !== "" || /\s/.test(raw)) {
    return {
      ok: false,
      reason: "The setting INVITE_ACCEPT_URL must have no user name, no spaces and no # part.",
    };
  }
  return { ok: true, config: { acceptUrl: url.toString(), perDay } };
}
