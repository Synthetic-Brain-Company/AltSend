import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { SEND_LIMITER_NAME, type SendSlotAnswer } from "./send-limiter.js";

// These tests run in the real Cloudflare runtime (`pnpm test:workers`).
// The settings come from `vitest.config.ts`: a burst of 3, a marketing cap of 2, and a rate so
// low (0.001 a second, one slot in 1,000 seconds) that no slot comes back while a test runs.

let counter = 0;
// A new name gives a new limiter with its own state, so one test never changes another.
const freshLimiter = () => env.SEND_LIMITER.getByName(`test-limiter-${++counter}`);

const allowedCount = (answers: SendSlotAnswer[]) => answers.filter((a) => a.allowed).length;

describe("SendLimiter", () => {
  it("can be reached with the name that every caller uses", async () => {
    const limiter = env.SEND_LIMITER.getByName(SEND_LIMITER_NAME);
    expect(await limiter.trySlot("transactional")).toEqual({ allowed: true });
  });

  it("allows a burst of sends, then asks the caller to wait", async () => {
    const limiter = freshLimiter();
    for (let i = 0; i < 3; i++) {
      expect(await limiter.trySlot("transactional")).toEqual({ allowed: true });
    }
    const denied = await limiter.trySlot("transactional");
    expect(denied).toMatchObject({ allowed: false, reason: "rate" });
    if (denied.allowed) return;
    // One slot comes back after about 1,000 seconds.
    expect(denied.retryAfterMs).toBeGreaterThan(900_000);
    expect(denied.retryAfterMs).toBeLessThanOrEqual(1_000_000);
  });

  it("holds marketing at the daily cap but never holds transactional (hard rule 3)", async () => {
    const limiter = freshLimiter();
    expect(await limiter.trySlot("marketing")).toEqual({ allowed: true });
    expect(await limiter.trySlot("marketing")).toEqual({ allowed: true });

    const capped = await limiter.trySlot("marketing");
    expect(capped).toMatchObject({ allowed: false, reason: "marketing_daily_cap" });
    if (capped.allowed) return;
    expect(capped.retryAfterMs).toBeGreaterThan(0);
    expect(capped.retryAfterMs).toBeLessThanOrEqual(86_400_000);

    // The cap held marketing. The one slot that is left goes to transactional, which the
    // marketing cap never held. A capped marketing send took no slot, so the slot is still here.
    expect(await limiter.trySlot("transactional")).toEqual({ allowed: true });
    expect(await limiter.trySlot("marketing")).toMatchObject({
      allowed: false,
      reason: "marketing_daily_cap",
    });
  });

  it("gives every send its own slot when many sends ask at the same moment", async () => {
    const limiter = freshLimiter();
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => limiter.trySlot("transactional")),
    );
    expect(allowedCount(answers)).toBe(3);
    for (const answer of answers.filter((a) => !a.allowed)) {
      expect(answer).toMatchObject({ allowed: false, reason: "rate" });
    }
  });

  it("keeps to the marketing cap when many marketing sends ask at the same moment", async () => {
    const limiter = freshLimiter();
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => limiter.trySlot("marketing")),
    );
    expect(allowedCount(answers)).toBe(2);
    for (const answer of answers.filter((a) => !a.allowed)) {
      expect(answer).toMatchObject({ allowed: false, reason: "marketing_daily_cap" });
    }
  });

  it("refuses a stream name it does not know, and takes no slot for it", async () => {
    const limiter = freshLimiter();
    // A name that is neither stream must not pass as transactional and skip the marketing cap.
    // The error is caught inside the Durable Object. When an error crosses its edge, the runtime
    // also logs it as an uncaught exception, and the test tool counts that log as a failed run.
    const message = await runInDurableObject(limiter, (instance) =>
      instance.trySlot("promo" as never).then(
        () => "did not throw",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
    );
    expect(message).toBe("The stream must be transactional or marketing.");

    const answers = await Promise.all(
      Array.from({ length: 5 }, () => limiter.trySlot("transactional")),
    );
    expect(allowedCount(answers)).toBe(3);
  });

  describe("what it saves", () => {
    const savedState = (limiter: ReturnType<typeof freshLimiter>) =>
      runInDurableObject(limiter, (_instance, state) => state.storage.get("state"));

    it("saves the state after a send that went through", async () => {
      const limiter = freshLimiter();
      expect(await savedState(limiter)).toBeUndefined();
      await limiter.trySlot("marketing");
      expect(await savedState(limiter)).toMatchObject({ marketingSentToday: 1 });
    });

    it("saves nothing for a send that was held", async () => {
      const limiter = freshLimiter();
      for (let i = 0; i < 3; i++) await limiter.trySlot("transactional");
      const before = await savedState(limiter);
      expect(before).toBeDefined();

      const denied = await limiter.trySlot("transactional");
      expect(denied.allowed).toBe(false);
      // The held send did not change what is saved, so it did not use a slot or cause a write.
      expect(await savedState(limiter)).toEqual(before);
    });

    it("saves nothing for a first send that was held", async () => {
      // A marketing cap of 0 would hold the first send. Here the cap is 2, so fill it first.
      const limiter = freshLimiter();
      await limiter.trySlot("marketing");
      await limiter.trySlot("marketing");
      const before = await savedState(limiter);
      const capped = await limiter.trySlot("marketing");
      expect(capped.allowed).toBe(false);
      expect(await savedState(limiter)).toEqual(before);
    });
  });

  describe("a missing or bad setting", () => {
    // The Worker's settings are the same for every test. So this swaps them on one limiter
    // object, inside its own Durable Object, to run the real `trySlot` with bad settings.
    const withSettings = (settings: Record<string, string>) => {
      const limiter = freshLimiter();
      return runInDurableObject(limiter, async (instance) => {
        Reflect.set(instance, "env", settings);
        return instance.trySlot("transactional").then(
          () => "did not throw",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
      });
    };

    it("stops the limiter when a setting is missing, so nothing is sent", async () => {
      const message = await withSettings({ SES_RATE_PER_SECOND: "1", SES_BURST: "1" });
      expect(message).toBe(
        "The setting MARKETING_DAILY_CAP is not set. Set it in the Cloudflare settings and retry.",
      );
    });

    it("stops the limiter when a setting is bad", async () => {
      const message = await withSettings({
        SES_RATE_PER_SECOND: "fast",
        SES_BURST: "1",
        MARKETING_DAILY_CAP: "none",
      });
      expect(message).toMatch(/SES_RATE_PER_SECOND must be a plain number above 0/);
    });

    it("works with good settings, to show the swap itself does not break it", async () => {
      const message = await withSettings({
        SES_RATE_PER_SECOND: "1",
        SES_BURST: "1",
        MARKETING_DAILY_CAP: "none",
      });
      expect(message).toBe("did not throw");
    });
  });
});
