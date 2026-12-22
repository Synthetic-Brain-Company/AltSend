import { DurableObject } from "cloudflare:workers";
import {
  initialSendLimiterState,
  type SendLimiterState,
  type Stream,
  trySendSlot,
} from "@altsend/safeguards";
import { readSendLimiterConfig, type SendLimiterSettings } from "./send-limiter-settings.js";

// Every call to SES goes through one limiter for our whole SES account (D-011, D-029).
// Get it with the same name every time, so all sends share one set of slots.
export const SEND_LIMITER_NAME = "ses-account";

const STATE_KEY = "state";

// The answer to a caller. It holds no internal state, so no caller depends on it.
export type SendSlotAnswer =
  | { allowed: true }
  | { allowed: false; reason: "rate" | "marketing_daily_cap"; retryAfterMs: number };

// A Durable Object handles one request at a time while it waits on storage. This code awaits
// nothing but storage, so two sends can never take the same slot.
//
// The rules are in `trySendSlot` (`packages/safeguards`). This class only keeps the state and
// the settings. It never calls SES. The caller asks first, and sends only on `allowed: true`.
export class SendLimiter extends DurableObject<SendLimiterSettings> {
  async trySlot(stream: Stream): Promise<SendSlotAnswer> {
    // Without this check, a wrong stream name would pass as transactional and skip the
    // marketing cap.
    if (stream !== "transactional" && stream !== "marketing") {
      throw new Error("The stream must be transactional or marketing.");
    }
    const config = readSendLimiterConfig(this.env);
    const now = Date.now();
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
    await this.ctx.storage.put(STATE_KEY, decision.state);
    return { allowed: true };
  }
}
