import { createR2BodyStore, deliverMessage } from "@altsend/core";
import { createDb } from "@altsend/db";
import { sendRawEmail } from "@altsend/email";
import { type PipelineSettings, readDeliverConfig, readSesConfig } from "./pipeline-settings.js";
import { handleBatch } from "./queue-handler.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";

export { SendLimiter } from "./send-limiter.js";

// `HYPERDRIVE` is not in `wrangler.jsonc` yet. A Hyperdrive config needs an ID that Cloudflare
// gives when the config is made, and nobody has made it (D-032). The Worker checks for it.
type PipelineEnv = Env & PipelineSettings & { HYPERDRIVE?: { connectionString: string } };

export default {
  // Runs the transactional queue (D-030, D-032). One batch of jobs, one at a time.
  async queue(batch: MessageBatch<unknown>, env: PipelineEnv): Promise<void> {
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
        },
      });
      // Counts only. Nothing here names a message, an account or an address.
      console.log(JSON.stringify({ event: "queue_batch", ...summary }));
    } finally {
      await close();
    }
  },
};
