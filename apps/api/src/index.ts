import { authenticateApiKey, createR2BodyStore, sendTransactionalAs } from "@altsend/core";
import { createDb } from "@altsend/db";
import { type ApiSettings, readApiSettings } from "./api-settings.js";
import { createApp } from "./app.js";
import { errorBody, statusFor } from "./errors.js";

// The setting `MAX_REQUEST_BYTES` is not in `wrangler.jsonc`. See the note there and D-035. The
// HYPERDRIVE binding is there (D-041), and the Worker still checks for it, so a bad setup gives a
// clear answer and not a crash.
type ApiEnv = Env & ApiSettings & { HYPERDRIVE?: { connectionString: string } };

function notSetUp(reason: string): Response {
  // The reason names a setting and shows no value. The caller gets no detail.
  console.error(JSON.stringify({ event: "api_not_set_up", reason }));
  return Response.json(
    errorBody({
      code: "server_misconfigured",
      message: "The server is not set up yet. Try again later.",
    }),
    { status: statusFor("server_misconfigured") },
  );
}

export default {
  async fetch(request: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
    let maxRequestBytes: number;
    try {
      maxRequestBytes = readApiSettings(env).maxRequestBytes;
    } catch (error) {
      return notSetUp(error instanceof Error ? error.message : "settings");
    }
    const connectionString = env.HYPERDRIVE?.connectionString;
    if (typeof connectionString !== "string" || connectionString === "") {
      return notSetUp("The HYPERDRIVE binding is not set.");
    }

    // The connection opens on the first query, so an answer that needs no database costs none.
    const { db, close } = createDb(connectionString);
    const bodies = createR2BodyStore(env.BODIES);
    const app = createApp({
      maxRequestBytes,
      authenticate: (secret) => authenticateApiKey(db, secret),
      send: (caller, input) => sendTransactionalAs(db, caller, input, { bodies }),
      enqueue: async (job) => {
        await env.TRANSACTIONAL_QUEUE.send(job);
      },
    });
    try {
      return await app.fetch(request);
    } finally {
      ctx.waitUntil(close());
    }
  },
};
