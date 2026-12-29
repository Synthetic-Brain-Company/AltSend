import { describe, expect, it } from "vitest";
import {
  API_KEY_APPROVAL_MODES,
  checkKeyControls,
  type KeyCaller,
  MAX_DAILY_WRITE_LIMIT,
  mayAskApproval,
} from "./api-keys.js";

// The two controls that a key has besides its scopes (D-100). No database is needed.
const caller = (extra: Partial<KeyCaller> = {}): KeyCaller => ({
  kind: "key",
  accountId: "acc_example",
  keyId: "key_example",
  scopes: ["emails:read"],
  ...extra,
});

describe("checkKeyControls", () => {
  it("defaults to asking for approval and no limit", () => {
    expect(checkKeyControls({})).toEqual({
      ok: true,
      approvalMode: "pending_approval",
      dailyWriteLimit: null,
    });
    expect(checkKeyControls({ approvalMode: undefined, dailyWriteLimit: undefined })).toMatchObject(
      {
        ok: true,
        approvalMode: "pending_approval",
        dailyWriteLimit: null,
      },
    );
  });

  it.each(API_KEY_APPROVAL_MODES)("accepts the mode %s", (mode) => {
    expect(checkKeyControls({ approvalMode: mode })).toMatchObject({
      ok: true,
      approvalMode: mode,
    });
  });

  it.each(["", "Blocked", "ask", "auto", " blocked"])("refuses the mode %j", (mode) => {
    expect(checkKeyControls({ approvalMode: mode })).toMatchObject({
      ok: false,
      error: { code: "invalid_approval_mode", field: "approvalMode" },
    });
  });

  it.each([1, 2, 500, MAX_DAILY_WRITE_LIMIT])("accepts the limit %s", (limit) => {
    expect(checkKeyControls({ dailyWriteLimit: limit })).toMatchObject({
      ok: true,
      dailyWriteLimit: limit,
    });
  });

  it.each([0, -5, 0.5, 2.5, MAX_DAILY_WRITE_LIMIT + 1, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses the limit %s",
    (limit) => {
      expect(checkKeyControls({ dailyWriteLimit: limit })).toMatchObject({
        ok: false,
        error: { code: "invalid_key_limit", field: "dailyWriteLimit" },
      });
    },
  );

  it("says the largest limit in the message, so a person knows what to do", () => {
    const result = checkKeyControls({ dailyWriteLimit: 0 });
    expect(result.ok ? "" : result.error.message).toContain(String(MAX_DAILY_WRITE_LIMIT));
  });

  it("tells the mode problem before the limit problem", () => {
    expect(checkKeyControls({ approvalMode: "x", dailyWriteLimit: 0 })).toMatchObject({
      ok: false,
      error: { code: "invalid_approval_mode" },
    });
  });
});

describe("mayAskApproval", () => {
  it("is true for a key that asks, and for a caller with no mode", () => {
    expect(mayAskApproval(caller({ approvalMode: "pending_approval" }))).toBe(true);
    expect(mayAskApproval(caller())).toBe(true);
  });

  it("is false for a key in the mode blocked", () => {
    expect(mayAskApproval(caller({ approvalMode: "blocked" }))).toBe(false);
  });
});
