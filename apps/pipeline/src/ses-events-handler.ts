import { parseSesEventJob, type RecordEmailEventResult, type SesEventJob } from "@altsend/core";
import type { JobMessage } from "./queue-handler.js";

// What the pipeline Worker does with one batch from the SES news queue (D-037). The edge Worker
// checked the news and put one small job on the queue for each. This saves them. The real
// database is wired in `index.ts`, so plain tests cover this file.
//
// What happens to each job:
// - saved, or already saved before: the job is done, so it is acknowledged. A repeat is normal:
//   the queue delivers at least once, and EventBridge sends some news twice.
// - a job that is not valid, or a message that we do not know: nothing can ever save it, so it is
//   acknowledged and dropped. It is counted. The log names no message and no address.
// - an unexpected error (the database is down): the job is retried with the queue's own retry
//   settings. After the last try it goes to the dead-letter queue. Saving an event is safe to
//   repeat, so a retry never doubles anything.
//
// Jobs run one at a time, in the order they came. A bounce and a delivery for the same message
// can arrive in any order. The status only moves up, so the order does not matter.

export type EventDeps = {
  record: (job: SesEventJob) => Promise<RecordEmailEventResult>;
};

// Counts only. Nothing in it names a message, an account or an address.
export type EventBatchSummary = {
  recorded: number;
  duplicate: number;
  unknownMessage: number;
  invalid: number;
  errors: number;
};

export async function handleEventBatch(
  messages: readonly JobMessage[],
  deps: EventDeps,
): Promise<EventBatchSummary> {
  const summary: EventBatchSummary = {
    recorded: 0,
    duplicate: 0,
    unknownMessage: 0,
    invalid: 0,
    errors: 0,
  };
  for (const message of messages) {
    const job = parseSesEventJob(message.body);
    if (job === null) {
      summary.invalid += 1;
      message.ack();
      continue;
    }

    let result: RecordEmailEventResult;
    try {
      result = await deps.record(job);
    } catch {
      // The error is not logged: its text could hold part of a query.
      summary.errors += 1;
      message.retry();
      continue;
    }

    if (result.ok) {
      if (result.duplicate) summary.duplicate += 1;
      else summary.recorded += 1;
    } else if (result.error.code === "message_not_found") {
      summary.unknownMessage += 1;
    } else {
      summary.invalid += 1;
    }
    message.ack();
  }
  return summary;
}
