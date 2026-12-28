import { describe, expect, it } from "vitest";
import { parseSesEventJob } from "./ses-event-job.js";

const good = {
  messageId: "msg_abcdefghijklmnopqrstuvwx",
  type: "hard_bounce",
  sourceEventId: "ses:hard_bounce:msg_abcdefghijklmnopqrstuvwx",
  occurredAt: "2026-12-23T12:00:00Z",
};

describe("parseSesEventJob", () => {
  it("accepts a valid job and returns the four fields", () => {
    expect(parseSesEventJob(good)).toEqual(good);
  });

  it.each(["delivered", "hard_bounce", "soft_bounce", "complaint"])(
    "accepts the type %s",
    (type) => {
      expect(parseSesEventJob({ ...good, type })?.type).toBe(type);
    },
  );

  it.each(["reject", "delivery_delay"])("accepts the new type %s (D-055)", (type) => {
    expect(parseSesEventJob({ ...good, type })?.type).toBe(type);
  });

  it.each(["Reject", "rendering_failure", "delay", ""])("refuses the type %j", (type) => {
    expect(parseSesEventJob({ ...good, type })).toBeNull();
  });

  it("drops extra fields, so nothing unknown travels on", () => {
    expect(parseSesEventJob({ ...good, email: "person@example.org" })).toEqual(good);
  });

  it.each([null, undefined, "text", 5, true, [], [good]])("refuses the body %j", (body) => {
    expect(parseSesEventJob(body)).toBeNull();
  });

  it.each(["messageId", "type", "sourceEventId", "occurredAt"])(
    "refuses a job without %s",
    (name) => {
      const copy: Record<string, unknown> = { ...good };
      delete copy[name];
      expect(parseSesEventJob(copy)).toBeNull();
    },
  );

  it.each([
    ["messageId", ""],
    ["messageId", "msg-with-dash"],
    ["messageId", "has space"],
    ["messageId", "a".repeat(65)],
    ["messageId", 5],
    ["type", "open"],
    ["type", "click"],
    ["type", "Delivery"],
    ["type", 1],
    ["sourceEventId", ""],
    ["sourceEventId", "   "],
    ["sourceEventId", "x".repeat(201)],
    ["sourceEventId", 5],
    ["occurredAt", ""],
    ["occurredAt", "yesterday"],
    ["occurredAt", "2026-12-23"],
    ["occurredAt", "2026-12-23T12:00:00"],
    ["occurredAt", "2026-13-45T25:61:61Z"],
    ["occurredAt", 1766491200000],
  ])("refuses %s = %j", (name, value) => {
    expect(parseSesEventJob({ ...good, [name]: value })).toBeNull();
  });

  it("accepts the longest valid ID and key, and a time with a zone offset", () => {
    expect(parseSesEventJob({ ...good, messageId: "a".repeat(64) })).not.toBeNull();
    expect(parseSesEventJob({ ...good, sourceEventId: "x".repeat(200) })).not.toBeNull();
    expect(
      parseSesEventJob({ ...good, occurredAt: "2026-12-23T12:00:00.123+05:30" }),
    ).not.toBeNull();
  });
});
