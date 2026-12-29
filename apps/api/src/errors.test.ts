import { describe, expect, it } from "vitest";
import { errorBody, statusFor } from "./errors.js";

describe("errors", () => {
  it("uses 401 for a bad key, 403 for a missing scope, and 404 for a missing resource", () => {
    expect(statusFor("invalid_key")).toBe(401);
    expect(statusFor("missing_scope")).toBe(403);
    expect(statusFor("missing_role")).toBe(403);
    expect(statusFor("sender_domain_not_found")).toBe(404);
    expect(statusFor("sender_not_found")).toBe(404);
    expect(statusFor("key_not_found")).toBe(404);
    expect(statusFor("suppression_not_found")).toBe(404);
    expect(statusFor("activity_not_found")).toBe(404);
    expect(statusFor("event_not_found")).toBe(404);
    expect(statusFor("pause_not_found")).toBe(404);
  });

  it("uses 400 for a bad request and 413 for a body that is too big", () => {
    expect(statusFor("invalid_request")).toBe(400);
    expect(statusFor("invalid_email")).toBe(400);
    expect(statusFor("request_too_large")).toBe(413);
  });

  it("uses 503 when the queue is down and 500 for our own faults", () => {
    expect(statusFor("queue_unavailable")).toBe(503);
    expect(statusFor("internal_error")).toBe(500);
    expect(statusFor("server_misconfigured")).toBe(500);
  });

  it("writes the one error shape, and leaves out an empty field", () => {
    expect(errorBody({ code: "invalid_email", message: "Fix it.", field: "to" })).toEqual({
      error: { code: "invalid_email", message: "Fix it.", field: "to" },
    });
    const without = errorBody({ code: "not_found", message: "No such route." });
    expect(without).toEqual({ error: { code: "not_found", message: "No such route." } });
    expect("field" in without.error).toBe(false);
    expect(
      errorBody({ code: "not_found", message: "x", field: undefined }).error,
    ).not.toHaveProperty("field");
  });
});
