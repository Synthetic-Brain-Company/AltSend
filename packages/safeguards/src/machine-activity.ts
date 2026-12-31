// Tells a likely program from a person, for an open or a click on a marketing email (D-136).
// A pure function: no I/O, and the numbers and names come from the caller.
//
// Why it matters (CLAUDE.md, "Gotchas"): Apple Mail Privacy Protection and link scanners fake
// opens and clicks. A fake open says nothing about a person. So an event that looks like a
// program is marked `likelyMachine`. It is saved, and a customer may look at it, but nothing may
// bill, suppress, pause or act on it. Those rules are tested in `tests/safeguards`.
//
// It is a guess. A mark means "probably a program". A missing mark means "we found no sign of one",
// not "a person did it".

export type EngagementInput = {
  // The User-Agent header of the request, or null when there was none.
  userAgent: string | null;
  // The name of the network that the request came from, as the platform gives it (for example the
  // organization of the autonomous system), or null when unknown.
  network: string | null;
  // Seconds from when SES took the email to this request, or null when the email was not sent yet.
  secondsSinceSent: number | null;
};

export type MachineActivityConfig = {
  // A request this soon after the send, or sooner, is a program. A scanner fetches a link within
  // seconds of delivery. Zero turns this check off.
  minSecondsAfterSend: number;
  // Parts of network names that mark a mail privacy proxy, in lower case. A network name that has
  // one of them is a program.
  networks: readonly string[];
};

// The numbers that we use when the settings are not set. A setting overrides them.
export const DEFAULT_MACHINE_MIN_SECONDS = 10;
// Apple Mail Privacy Protection fetches pictures through Apple's own network, for every message.
export const DEFAULT_MACHINE_NETWORKS: readonly string[] = ["apple"];

export const MAX_MACHINE_MIN_SECONDS = 3600;
const MAX_NETWORKS = 20;
const MAX_NETWORK_LENGTH = 60;

// Names that scanners, previewers, crawlers and tools give themselves.
const PROGRAM_USER_AGENT =
  /bot\b|crawl|spider|preview|scan|prefetch|headless|monitor|check|fetch|python-requests|curl\/|wget|go-http-client|java\/|libwww|okhttp|node-fetch|axios|postman|safelinks|mimecast|proofpoint|barracuda|symantec|trend ?micro|fireeye|forcepoint|sophos|cisco|zscaler|urlscan|virustotal/i;

// Reads the two optional settings. A value that is not set, or is empty, gives the default. A bad
// value throws, and the error names the setting and never shows the value.
export function readMachineActivityConfig(settings: {
  minSeconds?: string | undefined;
  networks?: string | undefined;
}): MachineActivityConfig {
  let minSecondsAfterSend = DEFAULT_MACHINE_MIN_SECONDS;
  if (settings.minSeconds !== undefined && settings.minSeconds !== "") {
    const number = Number(settings.minSeconds);
    if (
      !/^\d{1,5}$/.test(settings.minSeconds) ||
      !Number.isSafeInteger(number) ||
      number > MAX_MACHINE_MIN_SECONDS
    ) {
      throw new Error(
        `The setting TRACKING_MACHINE_MIN_SECONDS must be a whole number of seconds from 0 to ${MAX_MACHINE_MIN_SECONDS}, such as 10. Fix it, or remove it to use the default.`,
      );
    }
    minSecondsAfterSend = number;
  }
  let networks: readonly string[] = DEFAULT_MACHINE_NETWORKS;
  if (settings.networks !== undefined && settings.networks !== "") {
    const names = settings.networks.split(",").map((name) => name.trim().toLowerCase());
    if (
      names.length > MAX_NETWORKS ||
      names.some((name) => name.length === 0 || name.length > MAX_NETWORK_LENGTH)
    ) {
      throw new Error(
        `The setting TRACKING_MACHINE_NETWORKS must be a list of 1 to ${MAX_NETWORKS} words separated by commas, each 1 to ${MAX_NETWORK_LENGTH} characters, such as apple,google. Fix it, or remove it to use the default.`,
      );
    }
    networks = [...new Set(names)];
  }
  return { minSecondsAfterSend, networks };
}

// True when the request looks like a program and not a person.
export function isLikelyMachine(input: EngagementInput, config: MachineActivityConfig): boolean {
  // A request with no User-Agent at all is a tool. A person's mail program or browser has one.
  if (input.userAgent === null || input.userAgent.trim() === "") return true;
  if (PROGRAM_USER_AGENT.test(input.userAgent)) return true;
  if (input.network !== null) {
    const network = input.network.toLowerCase();
    if (config.networks.some((name) => name !== "" && network.includes(name))) return true;
  }
  // Nobody opens an email before it was sent. A request that is too soon after it was sent is a
  // scanner that read the email on its way in.
  if (input.secondsSinceSent === null) return true;
  if (config.minSecondsAfterSend > 0 && input.secondsSinceSent <= config.minSecondsAfterSend) {
    return true;
  }
  return false;
}
