import { env } from "cloudflare:workers";
import { parseSesEventJob, type SesEventJob } from "@altsend/core";
import { describe, expect, it, vi } from "vitest";
import worker, { SES_EVENTS_PATH } from "./index.js";
import { KEY_HEADER } from "./ses-events.js";

// These tests run the real Worker in the real Cloudflare runtime. The queue is a fake that
// records what it was given, so a test can read the job.

const SECRET = "example-long-random-key-for-tests";
const MESSAGE_ID = "msg_abcdefghijklmnopqrstuvwx";

const settings = { SES_EVENTS_SECRET: SECRET, SES_EVENTS_MAX_BYTES: "262144" };

function makeEnv(sent: SesEventJob[], overrides: Record<string, unknown> = {}) {
  return {
    ...env,
    ...settings,
    SES_EVENTS_QUEUE: {
      send: async (job: SesEventJob) => {
        sent.push(job);
      },
    },
    ...overrides,
  } as unknown as Parameters<typeof worker.fetch>[1];
}

const event = (eventType: string, extra: Record<string, unknown> = {}) => ({
  version: "0",
  id: "12a18625-3328-fafd-2809-a5e16004f112",
  "detail-type": "Email Event",
  source: "aws.ses",
  account: "123456789012",
  time: "2026-12-23T12:00:00Z",
  region: "us-east-1",
  resources: [],
  detail: {
    eventType,
    mail: {
      messageId: "EXAMPLE7c191be45",
      destination: ["recipient@example.org"],
      tags: { message_id: [MESSAGE_ID] },
    },
    ...extra,
  },
});

const call = (
  environment: ReturnType<typeof makeEnv>,
  body: unknown,
  { path = SES_EVENTS_PATH, headers = { [KEY_HEADER]: SECRET } } = {},
) =>
  worker.fetch(
    new Request(`https://edge.example.com${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    environment,
  );

describe("the edge Worker", () => {
  it("takes a delivery, queues one job that the pipeline Worker accepts, and answers 200", async () => {
    const sent: SesEventJob[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const response = await call(makeEnv(sent), event("Delivery"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "queued" });
    expect(sent).toHaveLength(1);
    expect(parseSesEventJob(sent[0])).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ messageId: MESSAGE_ID, type: "delivered" });
    // One line with counts only. It does not name the message.
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(JSON.parse(line)).toEqual({ event: "ses_event", outcome: "queued", type: "delivered" });
    expect(line).not.toContain(MESSAGE_ID);
    log.mockRestore();
  });

  it("queues a hard bounce and a complaint", async () => {
    const sent: SesEventJob[] = [];
    await call(makeEnv(sent), event("Bounce", { bounce: { bounceType: "Permanent" } }));
    await call(makeEnv(sent), event("Complaint"));
    expect(sent.map((job) => job.type)).toEqual(["hard_bounce", "complaint"]);
  });

  it("answers 404 for any other path, and takes no news", async () => {
    const sent: SesEventJob[] = [];
    for (const path of ["/", "/v1/emails", "/ses-events/", "/SES-EVENTS", "/ses-events/extra"]) {
      const response = await call(makeEnv(sent), event("Delivery"), { path });
      expect(response.status).toBe(404);
    }
    expect(sent).toEqual([]);
  });

  it("answers 401 for a wrong key, and queues nothing", async () => {
    const sent: SesEventJob[] = [];
    const response = await call(makeEnv(sent), event("Delivery"), {
      headers: { [KEY_HEADER]: "wrong" },
    });
    expect(response.status).toBe(401);
    expect(sent).toEqual([]);
  });

  it.each(["SES_EVENTS_SECRET", "SES_EVENTS_MAX_BYTES"])(
    "answers 500 and takes no news when %s is not set, and does not show a value",
    async (name) => {
      const sent: SesEventJob[] = [];
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(makeEnv(sent, { [name]: undefined }), event("Delivery"));
      expect(response.status).toBe(500);
      const text = JSON.stringify(await response.json());
      expect(text).toContain("server_misconfigured");
      expect(text).not.toContain(SECRET);
      expect(sent).toEqual([]);
      // The log names the setting.
      expect(String(error.mock.calls.at(-1)?.[0])).toContain(name);
      expect(String(error.mock.calls.at(-1)?.[0])).not.toContain(SECRET);
      error.mockRestore();
    },
  );

  it("takes no news with an empty key, even when EventBridge sends an empty key too", async () => {
    const sent: SesEventJob[] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(makeEnv(sent, { SES_EVENTS_SECRET: "" }), event("Delivery"), {
      headers: { [KEY_HEADER]: "" },
    });
    expect(response.status).toBe(500);
    expect(sent).toEqual([]);
    error.mockRestore();
  });

  it("answers 503 when the queue is down, so that EventBridge sends the news again", async () => {
    const response = await call(
      makeEnv([], {
        SES_EVENTS_QUEUE: {
          send: async () => {
            throw new Error("The queue is down.");
          },
        },
      }),
      event("Delivery"),
    );
    expect(response.status).toBe(503);
  });

  it("works with the real queue binding from the Worker settings", async () => {
    // No fake: the binding in `wrangler.jsonc` accepts the job.
    const real = { ...env, ...settings } as unknown as Parameters<typeof worker.fetch>[1];
    const response = await call(real, event("Delivery"));
    expect(response.status).toBe(200);
  });
});
