import { parseSesEventJob, type SesEventJob } from "@altsend/core";
import { describe, expect, it } from "vitest";
import { type EventOutcome, handleSesEvent, KEY_HEADER, type SesEventDeps } from "./ses-events.js";

const SECRET = "example-long-random-key-for-tests";
const MESSAGE_ID = "msg_abcdefghijklmnopqrstuvwx";
const TIME = "2026-12-23T12:00:00Z";

// An event as EventBridge sends it for the SES types that we use. The fields are the ones in the
// AWS docs. The recipient address is in the event on purpose: it must never reach the queue.
function sesEvent(
  eventType: string,
  extra: Record<string, unknown> = {},
  over: Record<string, unknown> = {},
) {
  return {
    version: "0",
    id: "12a18625-3328-fafd-2809-a5e16004f112",
    "detail-type": "Email Event",
    source: "aws.ses",
    account: "123456789012",
    time: TIME,
    region: "us-east-1",
    resources: ["arn:aws:ses:us-east-1:123456789012:identity/example.com"],
    detail: {
      eventType,
      mail: {
        timestamp: "2026-12-23T11:59:00.000Z",
        source: "sender@example.com",
        messageId: "EXAMPLE7c191be45-e9aedb9a-02f9-4d12-a87d-dd0099a07f8a-000000",
        destination: ["recipient@example.org"],
        tags: { message_id: [MESSAGE_ID], "ses:configuration-set": ["ConfigSet"] },
      },
      ...extra,
    },
    ...over,
  };
}
const delivery = () =>
  sesEvent("Delivery", { delivery: { recipients: ["recipient@example.org"] } });
const complaint = () =>
  sesEvent("Complaint", {
    complaint: { complainedRecipients: [{ emailAddress: "recipient@example.org" }] },
  });
const bounce = (bounceType: string) =>
  sesEvent("Bounce", {
    bounce: { bounceType, bouncedRecipients: [{ emailAddress: "recipient@example.org" }] },
  });

type Setup = { deps: SesEventDeps; queued: SesEventJob[]; reports: EventOutcome[] };
function setup(over: Partial<SesEventDeps> = {}): Setup {
  const queued: SesEventJob[] = [];
  const reports: EventOutcome[] = [];
  const deps: SesEventDeps = {
    secret: SECRET,
    maxBytes: 262_144,
    enqueue: async (job) => {
      queued.push(job);
    },
    report: (outcome) => reports.push(outcome),
    ...over,
  };
  return { deps, queued, reports };
}

function post(body: unknown, headers: Record<string, string> = { [KEY_HEADER]: SECRET }) {
  return new Request("https://edge.example.com/ses-events", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("handleSesEvent", () => {
  describe("the news that is queued", () => {
    it.each([
      ["a delivery", delivery(), "delivered"],
      ["a complaint", complaint(), "complaint"],
      ["a permanent bounce", bounce("Permanent"), "hard_bounce"],
      ["a transient bounce", bounce("Transient"), "soft_bounce"],
      ["an undetermined bounce, as soft", bounce("Undetermined"), "soft_bounce"],
    ])("queues %s as one job and answers at once", async (_name, event, type) => {
      const { deps, queued, reports } = setup();
      const response = await handleSesEvent(post(event), deps);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "queued" });
      expect(queued).toEqual([
        {
          messageId: MESSAGE_ID,
          type,
          sourceEventId: `ses:${type}:${MESSAGE_ID}`,
          occurredAt: TIME,
        },
      ]);
      expect(reports).toEqual([{ outcome: "queued", type }]);
    });

    // D-055: a reject and a delay are news we keep.
    it.each([
      ["a reject", sesEvent("Reject", { reject: { reason: "Bad content" } }), "reject"],
      [
        "a delivery delay",
        sesEvent("DeliveryDelay", { deliveryDelay: { delayType: "MailboxFull" } }),
        "delivery_delay",
      ],
    ])("queues %s as one job and answers at once", async (_name, event, type) => {
      const { deps, queued, reports } = setup();
      const response = await handleSesEvent(post(event), deps);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "queued" });
      expect(queued).toEqual([
        {
          messageId: MESSAGE_ID,
          type,
          sourceEventId: `ses:${type}:${MESSAGE_ID}`,
          occurredAt: TIME,
        },
      ]);
      expect(reports).toEqual([{ outcome: "queued", type }]);
      expect(parseSesEventJob(queued[0])).toEqual(queued[0]);
    });

    it("puts no reason and no SES text from a reject or a delay on the queue", async () => {
      for (const event of [
        sesEvent("Reject", { reject: { reason: "Bad content, a virus was found" } }),
        sesEvent("DeliveryDelay", {
          deliveryDelay: {
            delayType: "MailboxFull",
            delayedRecipients: [{ emailAddress: "recipient@example.org", status: "4.2.2" }],
          },
        }),
      ]) {
        const { deps, queued } = setup();
        await handleSesEvent(post(event), deps);
        const text = JSON.stringify(queued);
        expect(text).not.toContain("virus");
        expect(text).not.toContain("MailboxFull");
        expect(text).not.toContain("recipient@example.org");
        expect(Object.keys(queued[0] ?? {}).sort()).toEqual([
          "messageId",
          "occurredAt",
          "sourceEventId",
          "type",
        ]);
      }
    });

    it.each(["Reject", "DeliveryDelay"])(
      "ignores a %s for mail that has no message_id tag, as for any other news",
      async (eventType) => {
        const { deps, queued, reports } = setup();
        const response = await handleSesEvent(
          post(sesEvent(eventType, { mail: { tags: {} } })),
          deps,
        );
        expect(await response.json()).toEqual({ status: "ignored" });
        expect(queued).toEqual([]);
        expect(reports).toEqual([{ outcome: "ignored", reason: "no_message_id" }]);
      },
    );

    it.each(["Reject", "DeliveryDelay"])(
      "answers 503 for a %s when the queue is down, so EventBridge sends it again",
      async (eventType) => {
        const { deps, reports } = setup({
          enqueue: async () => {
            throw new Error("queue down");
          },
        });
        const response = await handleSesEvent(post(sesEvent(eventType)), deps);
        expect(response.status).toBe(503);
        expect(reports).toEqual([{ outcome: "rejected", code: "queue_unavailable" }]);
      },
    );

    it("gives a reject the same key under another EventBridge ID", async () => {
      const first = setup();
      const second = setup();
      await handleSesEvent(post(sesEvent("Reject")), first.deps);
      await handleSesEvent(post(sesEvent("Reject", {}, { id: "another-id-0002" })), second.deps);
      expect(first.queued[0]?.sourceEventId).toBe(second.queued[0]?.sourceEventId);
    });

    it("makes a job that the pipeline Worker accepts", async () => {
      for (const event of [delivery(), complaint(), bounce("Permanent"), bounce("Transient")]) {
        const { deps, queued } = setup();
        await handleSesEvent(post(event), deps);
        expect(parseSesEventJob(queued[0])).toEqual(queued[0]);
      }
    });

    it("puts no address and no SES text on the queue", async () => {
      const { deps, queued } = setup();
      await handleSesEvent(post(complaint()), deps);
      const text = JSON.stringify(queued);
      expect(text).not.toContain("recipient@example.org");
      expect(text).not.toContain("sender@example.com");
      expect(text).not.toContain("EXAMPLE7c191be45");
      expect(Object.keys(queued[0] ?? {}).sort()).toEqual([
        "messageId",
        "occurredAt",
        "sourceEventId",
        "type",
      ]);
    });

    it("gives the same key to the same news under another EventBridge ID", async () => {
      const first = setup();
      const second = setup();
      await handleSesEvent(post(delivery()), first.deps);
      await handleSesEvent(post(sesEvent("Delivery", {}, { id: "another-id-0001" })), second.deps);
      expect(first.queued[0]?.sourceEventId).toBe(second.queued[0]?.sourceEventId);
    });

    it("gives a different key to a different message or a different type", async () => {
      const { deps, queued } = setup();
      await handleSesEvent(post(delivery()), deps);
      await handleSesEvent(post(complaint()), deps);
      const other = delivery();
      other.detail.mail.tags.message_id = ["msg_zzzzzzzzzzzzzzzzzzzzzzzz"];
      await handleSesEvent(post(other), deps);
      expect(new Set(queued.map((job) => job.sourceEventId)).size).toBe(3);
    });

    it("uses the time of the event as the time it happened", async () => {
      const { deps, queued } = setup();
      await handleSesEvent(
        post(sesEvent("Delivery", {}, { time: "2026-12-23T09:30:00.250+05:30" })),
        deps,
      );
      expect(queued[0]?.occurredAt).toBe("2026-12-23T09:30:00.250+05:30");
    });

    it("accepts news with extra fields that it does not know", async () => {
      const { deps, queued } = setup();
      const event = sesEvent("Delivery", { somethingNew: { a: 1 } }, { extra: [1, 2, 3] });
      expect((await handleSesEvent(post(event), deps)).status).toBe(200);
      expect(queued).toHaveLength(1);
    });
  });

  describe("news that is answered and dropped", () => {
    it.each(["Send", "Open", "Click", "Subscription", "Rendering Failure", ""])(
      "ignores the event type %j",
      async (eventType) => {
        const { deps, queued, reports } = setup();
        const response = await handleSesEvent(post(sesEvent(eventType)), deps);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: "ignored" });
        expect(queued).toEqual([]);
        expect(reports).toEqual([{ outcome: "ignored", reason: "event_type" }]);
      },
    );

    it("ignores mail that has no message_id tag", async () => {
      const event = delivery();
      event.detail.mail.tags = { "ses:configuration-set": ["ConfigSet"] } as never;
      const { deps, queued, reports } = setup();
      const response = await handleSesEvent(post(event), deps);
      expect(await response.json()).toEqual({ status: "ignored" });
      expect(queued).toEqual([]);
      expect(reports).toEqual([{ outcome: "ignored", reason: "no_message_id" }]);
    });

    it.each([
      ["no mail object", () => ({ ...delivery(), detail: { eventType: "Delivery" } })],
      ["an empty tag list", () => sesEvent("Delivery", { mail: { tags: { message_id: [] } } })],
      [
        "an ID with a dash",
        () => sesEvent("Delivery", { mail: { tags: { message_id: ["msg-bad"] } } }),
      ],
      [
        "an ID that is too long",
        () => sesEvent("Delivery", { mail: { tags: { message_id: ["a".repeat(65)] } } }),
      ],
      ["an empty ID", () => sesEvent("Delivery", { mail: { tags: { message_id: [""] } } })],
      [
        "the ID under another tag name",
        () => sesEvent("Delivery", { mail: { tags: { other: [MESSAGE_ID] } } }),
      ],
    ])("ignores %s", async (_name, make) => {
      const { deps, queued } = setup();
      const response = await handleSesEvent(post(make()), deps);
      expect(response.status).toBe(200);
      expect(queued).toEqual([]);
    });

    it("uses the first value of the tag", async () => {
      const event = sesEvent("Delivery", {
        mail: { tags: { message_id: [MESSAGE_ID, "msg_second0000000000000000"] } },
      });
      const { deps, queued } = setup();
      await handleSesEvent(post(event), deps);
      expect(queued[0]?.messageId).toBe(MESSAGE_ID);
    });
  });

  describe("the key", () => {
    it.each(["GET", "PUT", "DELETE", "PATCH"])("refuses the method %s", async (method) => {
      const { deps, queued, reports } = setup();
      const response = await handleSesEvent(
        new Request("https://edge.example.com/ses-events", {
          method,
          headers: { [KEY_HEADER]: SECRET },
        }),
        deps,
      );
      expect(response.status).toBe(405);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "method_not_allowed",
      );
      expect(queued).toEqual([]);
      expect(reports).toEqual([{ outcome: "rejected", code: "method_not_allowed" }]);
    });

    it.each([
      ["no key", {}],
      ["an empty key", { [KEY_HEADER]: "" }],
      ["a wrong key", { [KEY_HEADER]: "wrong-key" }],
      ["a key with one more character", { [KEY_HEADER]: `${SECRET}x` }],
      ["a key with one less character", { [KEY_HEADER]: SECRET.slice(0, -1) }],
      ["the key in lower case", { [KEY_HEADER]: SECRET.toUpperCase() }],
      ["the key in the wrong header", { authorization: SECRET }],
      ["the key as a Bearer token", { authorization: `Bearer ${SECRET}` }],
    ])("refuses %s, queues nothing and does not read the body", async (_name, headers) => {
      const { deps, queued, reports } = setup();
      const request = post(delivery(), headers);
      const response = await handleSesEvent(request, deps);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: { code: "unauthorized", message: "The key is missing or wrong." },
      });
      expect(request.bodyUsed).toBe(false);
      expect(queued).toEqual([]);
      expect(reports).toEqual([{ outcome: "rejected", code: "unauthorized" }]);
    });

    it("accepts the right key", async () => {
      const { deps } = setup();
      expect((await handleSesEvent(post(delivery()), deps)).status).toBe(200);
    });

    it("answers a wrong key the same way whatever the news says", async () => {
      const { deps } = setup();
      const a = await handleSesEvent(post(delivery(), { [KEY_HEADER]: "x" }), deps);
      const b = await handleSesEvent(post("not json", { [KEY_HEADER]: "x" }), deps);
      expect(a.status).toBe(b.status);
      expect(await a.json()).toEqual(await b.json());
    });
  });

  describe("the size limit", () => {
    const small = (limit: number) => setup({ maxBytes: limit });
    const bodyOf = (length: number) => {
      const base = JSON.stringify(delivery());
      // Spaces after the JSON keep it valid and make it exactly `length` bytes.
      return base + " ".repeat(length - base.length);
    };

    it("refuses a body that says it is too large, before reading it", async () => {
      const { deps, queued } = small(100);
      const request = post(delivery(), { [KEY_HEADER]: SECRET, "content-length": "101" });
      const response = await handleSesEvent(request, deps);
      expect(response.status).toBe(413);
      expect(request.bodyUsed).toBe(false);
      expect(queued).toEqual([]);
    });

    it("takes a body of exactly the limit, and refuses one byte more", async () => {
      const length = JSON.stringify(delivery()).length + 50;
      const fits = small(length);
      expect((await handleSesEvent(post(bodyOf(length)), fits.deps)).status).toBe(200);
      const over = small(length);
      expect((await handleSesEvent(post(bodyOf(length + 1)), over.deps)).status).toBe(413);
      expect(over.queued).toEqual([]);
    });

    it("stops a body that lies about its size", async () => {
      const { deps, queued } = small(100);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(60)));
          controller.enqueue(new TextEncoder().encode("x".repeat(60)));
          controller.close();
        },
      });
      const request = new Request("https://edge.example.com/ses-events", {
        method: "POST",
        headers: { [KEY_HEADER]: SECRET, "content-length": "10" },
        body: stream,
        // @ts-expect-error The Node and Workers runtimes need this for a stream body.
        duplex: "half",
      });
      const response = await handleSesEvent(request, deps);
      expect(response.status).toBe(413);
      expect(queued).toEqual([]);
    });
  });

  describe("news that is not valid", () => {
    it.each([
      ["text that is not JSON", "not json"],
      ["an empty body", ""],
      ["a JSON number", "5"],
      ["a JSON list", "[]"],
      ["null", "null"],
      [
        "an event from another source",
        JSON.stringify(sesEvent("Delivery", {}, { source: "aws.sns" })),
      ],
      ["an event with no source", JSON.stringify(sesEvent("Delivery", {}, { source: undefined }))],
      ["an event with no id", JSON.stringify(sesEvent("Delivery", {}, { id: undefined }))],
      ["an event with an empty id", JSON.stringify(sesEvent("Delivery", {}, { id: "" }))],
      [
        "an event with a too long id",
        JSON.stringify(sesEvent("Delivery", {}, { id: "x".repeat(201) })),
      ],
      ["an event with no time", JSON.stringify(sesEvent("Delivery", {}, { time: undefined }))],
      ["an event with a bad time", JSON.stringify(sesEvent("Delivery", {}, { time: "yesterday" }))],
      [
        "an event with a time with no zone",
        JSON.stringify(sesEvent("Delivery", {}, { time: "2026-12-23T12:00:00" })),
      ],
      ["an event with no detail", JSON.stringify(sesEvent("Delivery", {}, { detail: undefined }))],
      ["an event with no event type", JSON.stringify({ ...delivery(), detail: { mail: {} } })],
      ["a bounce with no bounce object", JSON.stringify(sesEvent("Bounce"))],
      ["a bounce with an unknown type", JSON.stringify(bounce("Weird"))],
      ["a bounce with a type in lower case", JSON.stringify(bounce("permanent"))],
      [
        "tags that are text and not a list",
        JSON.stringify(sesEvent("Delivery", { mail: { tags: { message_id: MESSAGE_ID } } })),
      ],
    ])("answers 400 for %s, and queues nothing", async (_name, body) => {
      const { deps, queued, reports } = setup();
      const response = await handleSesEvent(post(body), deps);
      expect(response.status).toBe(400);
      const answer = (await response.json()) as { error: { code: string; message: string } };
      expect(answer.error.code).toBe("invalid_request");
      expect(queued).toEqual([]);
      expect(reports).toEqual([{ outcome: "rejected", code: "invalid_request" }]);
    });

    it("does not repeat the body in the answer", async () => {
      const { deps } = setup();
      const response = await handleSesEvent(post(JSON.stringify(bounce("Weird"))), deps);
      const text = JSON.stringify(await response.json());
      expect(text).not.toContain("recipient@example.org");
      expect(text).not.toContain("Weird");
    });
  });

  describe("when the queue is down", () => {
    it("answers 503 so that EventBridge sends the news again, and reports it", async () => {
      const { deps, reports } = setup({
        enqueue: async () => {
          throw new Error("The queue is down.");
        },
      });
      const response = await handleSesEvent(post(delivery()), deps);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: {
          code: "queue_unavailable",
          message: "The queue is not available. Send the event again.",
        },
      });
      expect(reports).toEqual([{ outcome: "rejected", code: "queue_unavailable" }]);
    });

    it("does not show the error text from the queue", async () => {
      const { deps } = setup({
        enqueue: async () => {
          throw new Error("secret detail from the queue");
        },
      });
      const text = JSON.stringify(await (await handleSesEvent(post(delivery()), deps)).json());
      expect(text).not.toContain("secret detail");
    });
  });

  it("reports exactly once per request, and never names a message", async () => {
    const cases: unknown[] = [delivery(), sesEvent("Open"), "bad", bounce("Weird")];
    for (const body of cases) {
      const { deps, reports } = setup();
      await handleSesEvent(post(body), deps);
      expect(reports).toHaveLength(1);
      expect(JSON.stringify(reports)).not.toContain(MESSAGE_ID);
    }
  });
});
