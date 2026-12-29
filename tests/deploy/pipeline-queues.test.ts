import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Checks the queue lines of `wrangler.jsonc` (D-057). A name that drifts, or a dead-letter queue
// that nobody reads, would lose SES news in silence, and no other test would see it.

type Consumer = {
  queue: string;
  max_retries?: number;
  retry_delay?: number;
  dead_letter_queue?: string;
};
type Config = {
  queues: { consumers: Consumer[]; producers: { queue: string }[] };
  vars: Record<string, string>;
};

// The file has whole-line comments. Nothing else is not JSON.
const text = readFileSync(new URL("../../apps/pipeline/wrangler.jsonc", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => !line.trim().startsWith("//"))
  .join("\n");
const config = JSON.parse(text) as Config;
const consumers = config.queues.consumers;
const consumerFor = (queue: string) => consumers.find((consumer) => consumer.queue === queue);

describe("the queues in wrangler.jsonc", () => {
  it("names the SES news queue in a setting, and that queue has a consumer", () => {
    const name = config.vars.SES_EVENTS_QUEUE_NAME;
    expect(name).toBe("altsend-ses-events");
    expect(consumerFor(name ?? "")).toBeDefined();
  });

  it("names the SES news dead-letter queue in a setting, and that queue has a consumer", () => {
    const name = config.vars.SES_EVENTS_DEAD_LETTER_QUEUE_NAME;
    expect(name).toBe("altsend-ses-events-dlq");
    expect(consumerFor(name ?? "")).toBeDefined();
  });

  it("makes the news queue send its failures to the queue that the setting names", () => {
    const news = consumerFor(config.vars.SES_EVENTS_QUEUE_NAME ?? "");
    expect(news?.dead_letter_queue).toBe(config.vars.SES_EVENTS_DEAD_LETTER_QUEUE_NAME);
  });

  it("keeps the two names different, so the Worker can tell them apart", () => {
    expect(config.vars.SES_EVENTS_QUEUE_NAME).not.toBe(
      config.vars.SES_EVENTS_DEAD_LETTER_QUEUE_NAME,
    );
  });

  it("tries the dead-letter news again for many hours: at least 50 tries, 5 minutes or more apart", () => {
    const dead = consumerFor(config.vars.SES_EVENTS_DEAD_LETTER_QUEUE_NAME ?? "");
    expect(dead?.max_retries).toBeGreaterThanOrEqual(50);
    expect(dead?.max_retries).toBeLessThanOrEqual(100);
    expect(dead?.retry_delay).toBeGreaterThanOrEqual(300);
    // The whole run is at least 4 hours, so a long database outage is covered.
    expect((dead?.max_retries ?? 0) * (dead?.retry_delay ?? 0)).toBeGreaterThanOrEqual(4 * 3600);
  });

  it("gives the dead-letter queue no dead-letter queue of its own, so news is not passed round for ever", () => {
    const dead = consumerFor(config.vars.SES_EVENTS_DEAD_LETTER_QUEUE_NAME ?? "");
    expect(dead?.dead_letter_queue).toBeUndefined();
  });

  it("keeps the transactional dead-letter queue without a reader, because the sweep covers it", () => {
    const transactional = consumerFor("altsend-transactional");
    expect(transactional?.dead_letter_queue).toBe("altsend-transactional-dlq");
    expect(consumerFor("altsend-transactional-dlq")).toBeUndefined();
  });

  it("keeps the marketing dead-letter queue without a reader, because the sweep covers it (D-106)", () => {
    const marketing = consumerFor("altsend-marketing");
    expect(marketing?.dead_letter_queue).toBe("altsend-marketing-dlq");
    expect(marketing?.max_retries).toBe(5);
    expect(consumerFor("altsend-marketing-dlq")).toBeUndefined();
    expect(config.vars.MARKETING_QUEUE_NAME).toBe("altsend-marketing");
    expect(config.queues.producers.map((producer) => producer.queue)).toContain(
      "altsend-marketing",
    );
  });

  it("does not give any other consumer a dead-letter queue that has no reader, except the two sending queues", () => {
    for (const consumer of consumers) {
      const target = consumer.dead_letter_queue;
      if (
        target === undefined ||
        target === "altsend-transactional-dlq" ||
        target === "altsend-marketing-dlq"
      ) {
        continue;
      }
      expect(consumerFor(target)).toBeDefined();
    }
  });
});
