// The rules that pause a stream when its mail goes bad. Auto-pause is on for every account.
// This is pure code: it gets counts and returns an answer. It reads no database and
// changes no state. The caller counts, saves the pause and tells the account.
//
// One stream is judged on its own numbers, and only that stream pauses. A pause on
// marketing never touches transactional mail (CLAUDE.md hard rule 3).
//
// The two rates below come from CLAUDE.md hard rule 4. Loosening them needs a
// docs/DECISIONS.md entry approved by Mridu.

export const DEFAULT_AUTO_PAUSE_RATES = {
  // Hard bounces as a share of the recipients of one send. 4%.
  maxBounceRatePerSend: 0.04,
  // Complaints as a share of the mail sent over the last 30 days. 0.08%.
  maxComplaintRate: 0.0008,
} as const;

export type AutoPauseConfig = {
  // Pause when the bounce rate of one send is at or above this. A share from 0 to 1.
  maxBounceRatePerSend: number;
  // Pause when the 30 day complaint rate is at or above this. A share from 0 to 1.
  maxComplaintRate: number;
  // Fewest emails a rate needs before it can pause a stream. It comes from settings, with
  // no default here, because one bounce out of one email must not pause an account.
  minSample: number;
};

export type AutoPauseInput = {
  // One send: all its recipients, and how many of them hard bounced. A soft bounce is not
  // counted, because it is not a reason to block an address (D-012).
  send: { recipients: number; hardBounces: number };
  // This stream over the last 30 days: emails sent, and complaints.
  last30Days: { sent: number; complaints: number };
};

export type AutoPauseReason = "bounce_rate" | "complaint_rate";

export type AutoPauseDecision = {
  pause: boolean;
  // Why. Empty when `pause` is false. Both can be true at once.
  reasons: AutoPauseReason[];
  // The rates it worked out, for the dashboard and the log. `null` when there were no emails.
  bounceRate: number | null;
  complaintRate: number | null;
};

function assertShare(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0 || value > 1) {
    throw new Error(`${name} must be a share above 0 and up to 1.`);
  }
}

function assertCount(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number of at least 0.`);
  }
}

export function assertAutoPauseConfig(config: AutoPauseConfig): void {
  assertShare(config.maxBounceRatePerSend, "maxBounceRatePerSend");
  assertShare(config.maxComplaintRate, "maxComplaintRate");
  if (!Number.isInteger(config.minSample) || config.minSample < 1) {
    throw new Error("minSample must be a whole number of at least 1.");
  }
}

// Says if a stream must pause. A rate with fewer emails behind it than `minSample` never pauses.
// Bad settings or bad counts throw: they are bugs in our code or config, not user errors.
export function evaluateAutoPause(
  config: AutoPauseConfig,
  input: AutoPauseInput,
): AutoPauseDecision {
  assertAutoPauseConfig(config);
  assertCount(input.send.recipients, "send.recipients");
  assertCount(input.send.hardBounces, "send.hardBounces");
  assertCount(input.last30Days.sent, "last30Days.sent");
  assertCount(input.last30Days.complaints, "last30Days.complaints");

  const { recipients, hardBounces } = input.send;
  const { sent, complaints } = input.last30Days;

  const bounceRate = recipients === 0 ? null : hardBounces / recipients;
  const complaintRate = sent === 0 ? null : complaints / sent;

  const reasons: AutoPauseReason[] = [];
  if (
    bounceRate !== null &&
    recipients >= config.minSample &&
    bounceRate >= config.maxBounceRatePerSend
  ) {
    reasons.push("bounce_rate");
  }
  if (
    complaintRate !== null &&
    sent >= config.minSample &&
    complaintRate >= config.maxComplaintRate
  ) {
    reasons.push("complaint_rate");
  }

  return { pause: reasons.length > 0, reasons, bounceRate, complaintRate };
}
