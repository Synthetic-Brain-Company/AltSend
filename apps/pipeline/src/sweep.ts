import type { QueuedMessage } from "@altsend/core";
import type { SweepConfig } from "./pipeline-settings.js";

// One run of the sweep (D-036). It does two things, and no runtime imports are needed, so the
// tests need no database, no queue and no clock.
//   1. It fails each transactional message that was claimed and never finished.
//   2. It puts a job back on the queue for each transactional message that is saved and still
//      waiting, and that no job has reached for a while.
// Step 1 comes first. It needs only the database, so a queue that is down cannot stop it.

// The most messages one `sendBatch` call takes (a Cloudflare Queues limit).
export const QUEUE_BATCH_LIMIT = 100;

export type SweepDeps = {
  now: () => Date;
  // Fails the claims nobody finished. Returns the messages it failed.
  failStuck: (input: { olderThan: Date; limit: number }) => Promise<QueuedMessage[]>;
  find: (input: { olderThan: Date; limit: number }) => Promise<QueuedMessage[]>;
  enqueue: (jobs: QueuedMessage[]) => Promise<void>;
  mark: (jobs: QueuedMessage[], at: Date) => Promise<void>;
};

export type SweepSummary = { failedStuck: number; found: number; queued: number };

// Each chunk is queued first, then stamped. If the queue fails, the chunk is not stamped, so
// the next run tries it again. If the stamp fails after the queue worked, the next run puts a
// second job for those messages. That is safe: the queue job sends an email once (D-030), and
// the stamp stops a third.
// An error stops the run. Chunks that were done stay done.
export async function runSweep(deps: SweepDeps, config: SweepConfig): Promise<SweepSummary> {
  const at = deps.now();
  const failedStuck = await deps.failStuck({
    olderThan: new Date(at.getTime() - config.stuckClaimMinAgeMs),
    limit: config.batchSize,
  });
  const found = await deps.find({
    olderThan: new Date(at.getTime() - config.minAgeMs),
    limit: config.batchSize,
  });
  let queued = 0;
  for (let start = 0; start < found.length; start += QUEUE_BATCH_LIMIT) {
    const chunk = found.slice(start, start + QUEUE_BATCH_LIMIT);
    await deps.enqueue(chunk);
    await deps.mark(chunk, at);
    queued += chunk.length;
  }
  return { failedStuck: failedStuck.length, found: found.length, queued };
}
