import type { SesEventJob } from "@altsend/core";
import { type EdgeSettings, readEdgeSettings } from "./edge-settings.js";
import { handleSesEvent } from "./ses-events.js";

// The path that the EventBridge connection calls. It is not part of `/v1`, `/switch` or `/mcp`.
export const SES_EVENTS_PATH = "/ses-events";

type EdgeEnv = Env & EdgeSettings;

function plain(code: string, message: string, status: number): Response {
  return Response.json({ error: { code, message } }, { status });
}

export default {
  async fetch(request: Request, env: EdgeEnv): Promise<Response> {
    if (new URL(request.url).pathname !== SES_EVENTS_PATH) {
      return plain("not_found", "There is nothing at this path.", 404);
    }
    let config: ReturnType<typeof readEdgeSettings>;
    try {
      config = readEdgeSettings(env);
    } catch (error) {
      // The reason names a setting and shows no value. The caller gets no detail.
      console.error(
        JSON.stringify({
          event: "edge_not_set_up",
          reason: error instanceof Error ? error.message : "settings",
        }),
      );
      return plain("server_misconfigured", "The server is not set up yet. Try again later.", 500);
    }
    return handleSesEvent(request, {
      secret: config.secret,
      maxBytes: config.maxBytes,
      enqueue: async (job: SesEventJob) => {
        await env.SES_EVENTS_QUEUE.send(job);
      },
      // Counts only. Nothing here names a message, an account or an address.
      report: (outcome) => console.log(JSON.stringify({ event: "ses_event", ...outcome })),
    });
  },
};
