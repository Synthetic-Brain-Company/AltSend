import type { FetchLike } from "@altsend/email";
import { describe, expect, it } from "vitest";
import {
  createDomainIdentityClient,
  type DomainIdentitySettings,
  readDomainIdentityConfig,
  stateOf,
} from "./domain-identity.js";

// Made-up values. No test calls SES.
const settings: DomainIdentitySettings = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "test-access-key-id",
  SES_SECRET_ACCESS_KEY: "test-secret-access-key",
  SES_CONFIGURATION_SET: "example-events",
};

const info = (dkimStatus: string, verified: boolean) => ({
  VerifiedForSendingStatus: verified,
  DkimAttributes: { Status: dkimStatus, Tokens: ["aaa111", "bbb222", "ccc333"] },
});
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("readDomainIdentityConfig", () => {
  it("builds the SES settings", () => {
    expect(readDomainIdentityConfig(settings)).toEqual({
      region: "us-east-1",
      accessKeyId: "test-access-key-id",
      secretAccessKey: "test-secret-access-key",
      configurationSetName: "example-events",
    });
  });

  it("adds the session token only when there is one", () => {
    expect(readDomainIdentityConfig({ ...settings, SES_SESSION_TOKEN: "token" })).toMatchObject({
      sessionToken: "token",
    });
    expect(readDomainIdentityConfig({ ...settings, SES_SESSION_TOKEN: "" })).not.toHaveProperty(
      "sessionToken",
    );
  });

  it.each([
    "SES_REGION",
    "SES_ACCESS_KEY_ID",
    "SES_SECRET_ACCESS_KEY",
    "SES_CONFIGURATION_SET",
  ] as const)("gives nothing when %s is missing or empty", (name) => {
    expect(readDomainIdentityConfig({ ...settings, [name]: undefined })).toBeUndefined();
    expect(readDomainIdentityConfig({ ...settings, [name]: "" })).toBeUndefined();
  });
});

describe("stateOf", () => {
  const make = (dkimStatus: string, verifiedForSending: boolean) =>
    stateOf({
      dkimTokens: [],
      dkimStatus: dkimStatus as "SUCCESS",
      verifiedForSending,
    });

  it("is verified only when DKIM passed and SES lets the domain send", () => {
    expect(make("SUCCESS", true)).toBe("verified");
    expect(make("SUCCESS", false)).toBe("pending");
  });

  it("is failed when DKIM failed, even if SES says it can send", () => {
    expect(make("FAILED", false)).toBe("failed");
    expect(make("FAILED", true)).toBe("failed");
  });

  it.each(["PENDING", "TEMPORARY_FAILURE", "NOT_STARTED"])("is pending for %s", (status) => {
    expect(make(status, false)).toBe("pending");
    expect(make(status, true)).toBe("pending");
  });
});

describe("createDomainIdentityClient", () => {
  it("makes a domain and reads its state and tokens", async () => {
    const requests: Request[] = [];
    const fetchLike: FetchLike = async (request) => {
      requests.push(request);
      return json(info("SUCCESS", true));
    };
    const client = createDomainIdentityClient(settings, fetchLike);
    expect(await client.create("mail.example.com")).toEqual({
      ok: true,
      identity: { state: "verified", dkimTokens: ["aaa111", "bbb222", "ccc333"] },
    });
    expect(await client.get("mail.example.com")).toMatchObject({ ok: true });
    expect(requests.map((r) => r.method)).toEqual(["POST", "GET"]);
  });

  it("deletes a domain", async () => {
    const fetchLike: FetchLike = async () => json({});
    expect(
      await createDomainIdentityClient(settings, fetchLike).remove("mail.example.com"),
    ).toEqual({
      ok: true,
    });
  });

  it.each([
    [400, "AlreadyExistsException", "exists"],
    [404, "NotFoundException", "not_found"],
    [429, "TooManyRequestsException", "unavailable"],
    [403, "AccessDeniedException", "unavailable"],
    [500, "InternalFailure", "unavailable"],
    [400, "LimitExceededException", "unavailable"],
  ])("turns the SES answer %s %s into %s", async (status, type, reason) => {
    const fetchLike: FetchLike = async () => json({}, status, { "x-amzn-ErrorType": type });
    const client = createDomainIdentityClient(settings, fetchLike);
    expect(await client.create("mail.example.com")).toEqual({ ok: false, reason });
    expect(await client.get("mail.example.com")).toEqual({ ok: false, reason });
  });

  it("says a failed delete is unavailable, and a missing identity is fine", async () => {
    const down: FetchLike = async () => json({}, 500, { "x-amzn-ErrorType": "InternalFailure" });
    expect(await createDomainIdentityClient(settings, down).remove("mail.example.com")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const gone: FetchLike = async () => json({}, 404, { "x-amzn-ErrorType": "NotFoundException" });
    expect(await createDomainIdentityClient(settings, gone).remove("mail.example.com")).toEqual({
      ok: true,
    });
  });

  it("answers unavailable and calls nothing when a setting is missing", async () => {
    const requests: Request[] = [];
    const fetchLike: FetchLike = async (request) => {
      requests.push(request);
      return json(info("SUCCESS", true));
    };
    const client = createDomainIdentityClient({}, fetchLike);
    const unavailable = { ok: false, reason: "unavailable" };
    expect(await client.create("mail.example.com")).toEqual(unavailable);
    expect(await client.get("mail.example.com")).toEqual(unavailable);
    expect(await client.remove("mail.example.com")).toEqual(unavailable);
    expect(requests).toEqual([]);
  });
});
