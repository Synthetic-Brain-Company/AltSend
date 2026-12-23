import type { QueuedMessage } from "@altsend/core";

// One run of the sweep (D-036). It puts a job back on the queue for each transactional message
// that is saved and still waiting, and that no job has reached for a while. No runtime imports,
// so the tests need no database, no queue and no clock.

// The most messages one `sendBatch` call takes (a Cloudflare Queues limit).
export const QUEUE_BATCH_LIMIT = 100;

export type SweepDeps = {
  now: () => Date;
  find: (input: { olderThan: Date; limit: number }) => Promise<QueuedMessage[]>;
  enqueue: (jobs: QueuedMessage[]) => Promise<void>;
  mark: (jobs: QueuedMessage[], at: Date) => Promise<void>;
};

export type SweepSummary = { found: number; queued: number };

// Each chunk is queued first, then stamped. If the queue fails, the chunk is not stamped, so
// the next run tries it again. If the stamp fails after the queue worked, the next run puts a
// second job for those messages. That is safe: the queue job sends an email once (D-030), and
// the stamp stops a third.
// An error stops the run. Chunks that were done stay done.
export async function runSweep(
  deps: SweepDeps,
  config: { minAgeMs: number; batchSize: number },
): Promise<SweepSummary> {
  const at = deps.now();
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
  return { found: found.length, queued };
}
