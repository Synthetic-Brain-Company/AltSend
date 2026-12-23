import {
  createR2BodyStore,
  deliverMessage,
  failStuckClaims,
  findStaleQueuedMessages,
  markMessagesQueued,
  recordEmailEventByMessageId,
} from "@altsend/core";
import { createDb } from "@altsend/db";
import { sendRawEmail } from "@altsend/email";
import {
  type PipelineSettings,
  readDeliverConfig,
  readSesConfig,
  readSweepConfig,
} from "./pipeline-settings.js";
import { handleBatch } from "./queue-handler.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";
import { handleEventBatch } from "./ses-events-handler.js";
import { runSweep } from "./sweep.js";

export { SendLimiter } from "./send-limiter.js";

// `HYPERDRIVE` is not in `wrangler.jsonc` yet. A Hyperdrive config needs an ID that Cloudflare
// gives when the config is made, and nobody has made it (D-032). The Worker checks for it.
// `SES_EVENTS_QUEUE_NAME` comes from `vars` in `wrangler.jsonc`. It is typed as plain text here,
// because the Worker must also work when it is missing or empty (it then means "no SES queue").
type PipelineEnv = Omit<Env, "SES_EVENTS_QUEUE_NAME"> &
  PipelineSettings & {
    HYPERDRIVE?: { connectionString: string };
    SES_EVENTS_QUEUE_NAME?: string | undefined;
  };

// Saves the news that the edge Worker queued. It needs only the database, so a missing SES
// setting cannot hold back a bounce or a complaint.
async function saveSesEvents(batch: MessageBatch<unknown>, env: PipelineEnv): Promise<void> {
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await handleEventBatch(batch.messages, {
      record: (job) => recordEmailEventByMessageId(db, job),
    });
    // Counts only. Nothing here names a message, an account or an address.
    console.log(JSON.stringify({ event: "ses_events_batch", ...summary }));
  } finally {
    await close();
  }
}

export default {
  // Runs both queues. The SES news queue is saved by `saveSesEvents` (D-037). Every other batch is
  // the transactional queue (D-030, D-032): one batch of jobs, one at a time.
  async queue(batch: MessageBatch<unknown>, env: PipelineEnv): Promise<void> {
    const eventsQueue = env.SES_EVENTS_QUEUE_NAME;
    if (typeof eventsQueue === "string" && eventsQueue !== "" && batch.queue === eventsQueue) {
      return saveSesEvents(batch, env);
    }

    // Settings first. A missing or bad one throws before the database is opened or a message is
    // claimed, so the queue tries the whole batch again later and nothing is lost.
    const sesConfig = readSesConfig(env);
    const config = readDeliverConfig(env);
    const connectionString = env.HYPERDRIVE?.connectionString;
    if (typeof connectionString !== "string" || connectionString === "") {
      throw new Error(
        "The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.",
      );
    }

    // Hyperdrive query caching must stay off for this config (CLAUDE.md, Gotchas).
    const { db, close } = createDb(connectionString);
    try {
      const bodies = createR2BodyStore(env.BODIES);
      const limiter = env.SEND_LIMITER.getByName(SEND_LIMITER_NAME);
      const summary = await handleBatch(batch.messages, {
        deliver: (job) =>
          deliverMessage(
            db,
            {
              now: () => new Date(),
              loadBody: (ref) => bodies.get(ref),
              takeSlot: (stream) => limiter.trySlot(stream),
              send: (input) => sendRawEmail(sesConfig, input),
            },
            config,
            job,
          ),
        requeue: async (job, delaySeconds) => {
          await env.TRANSACTIONAL_QUEUE.send(job, { delaySeconds });
          // Tell the sweep a job is on its way, so it does not add another (D-036).
          await markMessagesQueued(db, [job], new Date());
        },
      });
      // Counts only. Nothing here names a message, an account or an address.
      console.log(JSON.stringify({ event: "queue_batch", ...summary }));
    } finally {
      await close();
    }
  },

  // Runs on a schedule. Fails each claim that nobody finished, and puts a job back for each saved
  // transactional message that no job has reached for a while (D-036). A bad setting throws before the database is opened, so the run
  // fails in plain sight and the next one tries again.
  async scheduled(_controller: ScheduledController, env: PipelineEnv): Promise<void> {
    const config = readSweepConfig(env);
    const connectionString = env.HYPERDRIVE?.connectionString;
    if (typeof connectionString !== "string" || connectionString === "") {
      throw new Error(
        "The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.",
      );
    }
    const { db, close } = createDb(connectionString);
    try {
      const summary = await runSweep(
        {
          now: () => new Date(),
          failStuck: (input) => failStuckClaims(db, input),
          find: (input) => findStaleQueuedMessages(db, input),
          enqueue: async (jobs) => {
            await env.TRANSACTIONAL_QUEUE.sendBatch(jobs.map((job) => ({ body: job })));
          },
          mark: (jobs, at) => markMessagesQueued(db, jobs, at),
        },
        config,
      );
      // Counts only. Nothing here names a message, an account or an address.
      console.log(JSON.stringify({ event: "sweep", ...summary }));
    } finally {
      await close();
    }
  },
};
