import { DurableObject } from "cloudflare:workers";
import {
  initialSendLimiterState,
  type MarketingAccountState,
  type SendLimiterState,
  type Stream,
  tryMarketingAccountSlot,
  trySendSlot,
} from "@altsend/safeguards";
import {
  readMarketingShare,
  readMarketingWarmUp,
  readSendLimiterConfig,
  type SendLimiterSettings,
} from "./send-limiter-settings.js";

// Every call to SES goes through one limiter for our whole SES account (D-011, D-029).
// Get it with the same name every time, so all sends share one set of slots.
export const SEND_LIMITER_NAME = "ses-account";

const STATE_KEY = "state";
// The marketing count of one account is saved under this key and the account ID (D-147).
const ACCOUNT_KEY_PREFIX = "account:";

// The answer to a caller. It holds no internal state, so no caller depends on it.
export type SendSlotAnswer =
  | { allowed: true }
  | {
      allowed: false;
      reason: "rate" | "marketing_daily_cap" | "marketing_account_cap";
      retryAfterMs: number;
    };

// A Durable Object handles one request at a time while it waits on storage. This code awaits
// nothing but storage, so two sends can never take the same slot.
//
// The rules are in `trySendSlot` (`packages/safeguards`). This class only keeps the state and
// the settings. It never calls SES. The caller asks first, and sends only on `allowed: true`.
export class SendLimiter extends DurableObject<SendLimiterSettings> {
  // `accountId` is the account that sends. Only a marketing send uses it, for the cap of an
  // account (D-147). A transactional send never reads it.
  async trySlot(stream: Stream, accountId?: string): Promise<SendSlotAnswer> {
    // Without this check, a wrong stream name would pass as transactional and skip the
    // marketing cap.
    if (stream !== "transactional" && stream !== "marketing") {
      throw new Error("The stream must be transactional or marketing.");
    }
    const base = readSendLimiterConfig(this.env);
    // The warm-up schedule (D-132), the reserved slots and the cap of an account (D-147) are read
    // for a marketing send only. A mistake in these settings can stop marketing mail. It can never
    // stop a transactional send, which does not read them at all (CLAUDE.md, rule 3).
    const config =
      stream === "marketing"
        ? {
            ...base,
            marketingWarmUp: readMarketingWarmUp(this.env),
            ...readMarketingShare(this.env),
          }
        : base;
    const now = Date.now();

    // The cap of an account comes first, so a capped account takes no rate slot. Nothing is saved
    // here: the count of the account is saved only when the whole send is allowed.
    let account: { key: string; state: MarketingAccountState } | undefined;
    if (stream === "marketing" && config.marketingAccountDailyCap != null) {
      if (accountId === undefined || accountId === "") {
        throw new Error("A marketing send must name its account when the account cap is set.");
      }
      const key = `${ACCOUNT_KEY_PREFIX}${accountId}`;
      const counted = tryMarketingAccountSlot(
        config,
        await this.ctx.storage.get<MarketingAccountState>(key),
        now,
      );
      if (!counted.allowed) {
        return {
          allowed: false,
          reason: counted.reason,
          retryAfterMs: counted.retryAfterMs,
        };
      }
      account = { key, state: counted.state };
    }

    const saved = await this.ctx.storage.get<SendLimiterState>(STATE_KEY);
    const decision = trySendSlot(
      config,
      saved ?? initialSendLimiterState(config, now),
      stream,
      now,
    );
    if (!decision.allowed) {
      // A denied answer takes no slot. Its state is only a refill and a day change, and the next
      // call works that out again from the saved state. So there is nothing to save, and a
      // caller that keeps retrying does not cause a storage write each time.
      return {
        allowed: false,
        reason: decision.reason,
        retryAfterMs: decision.retryAfterMs,
      };
    }
    // One write for both, so the count of the account never moves without the slot.
    await this.ctx.storage.put({
      [STATE_KEY]: decision.state,
      ...(account === undefined ? {} : { [account.key]: account.state }),
    });
    return { allowed: true };
  }
}
