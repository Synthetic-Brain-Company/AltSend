import type { DeliverMessageResult } from "@altsend/core";

// What the queue Worker does with one batch of jobs (D-032). This file has no runtime imports,
// so plain tests cover it. The real database, SES, the limiter and R2 are wired in `index.ts`.
//
// A job is only two IDs. It never holds an address, a subject or a body.
//
// What happens to each job:
// - sent, failed or skipped: the job is done, so it is acknowledged.
// - held (the limiter, a pause, or SES slowing us down): a NEW job is sent to the same queue
//   with a delay, and the old one is acknowledged. This is on purpose. Retrying the old job
//   would count against `max_retries`, and a message held for a while would be dropped. The
//   job is safe to repeat: the claim in `deliverMessage` lets only one worker send.
// - an unexpected error (the database is down, the body store failed): the job is retried
//   with the queue's own retry settings. After the last try it goes to the dead-letter queue.
//   The message stays `queued` in Postgres, so nothing is lost.
// - a job that is not two valid IDs can never work, so it is acknowledged and dropped.

export type Job = { accountId: string; messageId: string };

export type JobMessage = {
  body: unknown;
  ack: () => void;
  retry: (options?: { delaySeconds?: number }) => void;
};

export type JobDeps = {
  deliver: (job: Job) => Promise<DeliverMessageResult>;
  // Puts a new job on the queue, to run after `delaySeconds`.
  requeue: (job: Job, delaySeconds: number) => Promise<void>;
};

// The most a queue can delay a message: 24 hours (a Cloudflare Queues limit).
export const MAX_DELAY_SECONDS = 86_400;

// Our IDs have letters, digits and an underscore only.
const ID = /^[A-Za-z0-9_]{1,64}$/;

export function parseJob(body: unknown): Job | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { accountId, messageId } = body as Record<string, unknown>;
  if (typeof accountId !== "string" || !ID.test(accountId)) return null;
  if (typeof messageId !== "string" || !ID.test(messageId)) return null;
  return { accountId, messageId };
}

// A wait in milliseconds, as whole seconds. Never 0 (a hot loop) and never above the queue limit.
export function delaySecondsFor(retryAfterMs: number): number {
  if (!Number.isFinite(retryAfterMs)) return 1;
  return Math.min(MAX_DELAY_SECONDS, Math.max(1, Math.ceil(retryAfterMs / 1000)));
}

// Counts only. Nothing in it names a message, an account or an address.
export type BatchSummary = {
  sent: number;
  failed: number;
  skipped: number;
  held: number;
  invalid: number;
  errors: number;
};

export async function handleBatch(
  messages: readonly JobMessage[],
  deps: JobDeps,
): Promise<BatchSummary> {
  const summary: BatchSummary = { sent: 0, failed: 0, skipped: 0, held: 0, invalid: 0, errors: 0 };
  // One at a time: the limiter and SES set the pace, and one job never waits on another.
  for (const message of messages) {
    const job = parseJob(message.body);
    if (job === null) {
      summary.invalid += 1;
      message.ack();
      continue;
    }

    let result: DeliverMessageResult;
    try {
      result = await deps.deliver(job);
    } catch {
      // The error is not logged: its text could hold part of a query or a body.
      summary.errors += 1;
      message.retry();
      continue;
    }

    if (result.outcome === "retry") {
      const delaySeconds = delaySecondsFor(result.retryAfterMs);
      try {
        await deps.requeue(job, delaySeconds);
      } catch {
        // The new job was not saved, so keep this one and try it again after the same wait.
        summary.errors += 1;
        message.retry({ delaySeconds });
        continue;
      }
      summary.held += 1;
      message.ack();
      continue;
    }

    summary[result.outcome] += 1;
    message.ack();
  }
  return summary;
}
