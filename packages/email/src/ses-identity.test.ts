import { describe, expect, it } from "vitest";
import type { FetchLike, SesConfig } from "./ses.js";
import { createEmailIdentity, deleteEmailIdentity, getEmailIdentity } from "./ses-identity.js";

// Made-up values. No test calls SES.
const config: SesConfig = {
  region: "us-east-1",
  accessKeyId: "test-access-key-id",
  secretAccessKey: "test-secret-access-key",
  configurationSetName: "example-events",
};

function stub(respond: () => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetchLike: FetchLike = async (request) => {
    requests.push(request);
    return respond();
  };
  return { fetchLike, requests };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const identityBody = (status = "NOT_STARTED", verified = false) => ({
  IdentityType: "DOMAIN",
  VerifiedForSendingStatus: verified,
  DkimAttributes: { SigningEnabled: true, Status: status, Tokens: ["aaa111", "bbb222", "ccc333"] },
});

describe("createEmailIdentity", () => {
  it("posts one signed request with the domain and our configuration set", async () => {
    const { fetchLike, requests } = stub(() => json(identityBody()));
    const result = await createEmailIdentity(config, "mail.example.com", fetchLike);
    expect(result).toEqual({
      ok: true,
      identity: {
        dkimTokens: ["aaa111", "bbb222", "ccc333"],
        dkimStatus: "NOT_STARTED",
        verifiedForSending: false,
      },
    });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("https://email.us-east-1.amazonaws.com/v2/email/identities");
    expect(request?.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=test-access-key-id\/\d{8}\/us-east-1\/ses\/aws4_request, /,
    );
    expect(await request?.json()).toEqual({
      EmailIdentity: "mail.example.com",
      ConfigurationSetName: "example-events",
    });
  });

  it("leaves out the configuration set when there is none", async () => {
    const { fetchLike, requests } = stub(() => json(identityBody()));
    const { configurationSetName: _name, ...plain } = config;
    await createEmailIdentity(plain, "mail.example.com", fetchLike);
    expect(await requests[0]?.json()).toEqual({ EmailIdentity: "mail.example.com" });
  });

  it("says ses_exists when SES already has the domain", async () => {
    const { fetchLike } = stub(() =>
      json({ message: "x" }, 400, { "x-amzn-ErrorType": "AlreadyExistsException" }),
    );
    expect(await createEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
      ok: false,
      error: { code: "ses_exists", retryable: false, errorType: "AlreadyExistsException" },
    });
  });

  it.each([
    [429, "TooManyRequestsException", "ses_throttled", true],
    [403, "AccessDeniedException", "ses_auth", false],
    [401, "UnrecognizedClientException", "ses_auth", false],
    [500, "InternalFailure", "ses_unavailable", true],
    [503, "ServiceUnavailable", "ses_unavailable", true],
    [400, "BadRequestException", "ses_invalid_request", false],
    [400, "LimitExceededException", "ses_rejected", false],
  ])("maps the SES answer %s %s to %s", async (status, type, code, retryable) => {
    const { fetchLike } = stub(() =>
      json({ message: "free text with a secret" }, status, { "x-amzn-ErrorType": type }),
    );
    const result = await createEmailIdentity(config, "mail.example.com", fetchLike);
    expect(result).toMatchObject({ ok: false, error: { code, retryable, httpStatus: status } });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("says ses_network when the request fails", async () => {
    const fetchLike: FetchLike = async () => {
      throw new Error("down");
    };
    expect(await createEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
      ok: false,
      error: { code: "ses_network", retryable: true },
    });
  });

  it.each([
    ["not json", () => new Response("nope", { status: 200 })],
    ["no DKIM block", () => json({ IdentityType: "DOMAIN" })],
    [
      "a token that is not plain",
      () => json({ DkimAttributes: { Status: "PENDING", Tokens: ["a b"] } }),
    ],
    [
      "tokens that are not a list",
      () => json({ DkimAttributes: { Status: "PENDING", Tokens: "abc" } }),
    ],
    [
      "a status that we do not know",
      () => json({ DkimAttributes: { Status: "MAYBE", Tokens: ["abc"] } }),
    ],
  ])("says ses_bad_response for an answer that is %s", async (_name, respond) => {
    const { fetchLike } = stub(respond);
    expect(await createEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
      ok: false,
      error: { code: "ses_bad_response", retryable: false },
    });
  });

  it.each([
    "",
    "localhost",
    "Example.com",
    "a b.com",
    "exa_mple.com",
    "-a.example.com",
    "a-.example.com",
    "example.c",
    "example.com/x",
    "example.com?x=1",
    "a..example.com",
    `${"a".repeat(64)}.com`,
    `${"a.".repeat(130)}com`,
  ])("refuses the domain %j without calling SES", async (domain) => {
    const { fetchLike, requests } = stub(() => json(identityBody()));
    expect(await createEmailIdentity(config, domain, fetchLike)).toMatchObject({
      ok: false,
      error: { code: "ses_invalid_request" },
    });
    expect(requests).toEqual([]);
  });

  it("refuses a bad region without calling SES", async () => {
    const { fetchLike, requests } = stub(() => json(identityBody()));
    const result = await createEmailIdentity(
      { ...config, region: "nowhere" },
      "mail.example.com",
      fetchLike,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "ses_invalid_request" } });
    expect(requests).toEqual([]);
  });
});

describe("getEmailIdentity", () => {
  it("reads the identity with a signed GET", async () => {
    const { fetchLike, requests } = stub(() => json(identityBody("SUCCESS", true)));
    const result = await getEmailIdentity(config, "mail.example.com", fetchLike);
    expect(result).toEqual({
      ok: true,
      identity: {
        dkimTokens: ["aaa111", "bbb222", "ccc333"],
        dkimStatus: "SUCCESS",
        verifiedForSending: true,
      },
    });
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe(
      "https://email.us-east-1.amazonaws.com/v2/email/identities/mail.example.com",
    );
    expect(requests[0]?.body).toBeNull();
  });

  it.each(["PENDING", "FAILED", "TEMPORARY_FAILURE", "NOT_STARTED", "SUCCESS"])(
    "passes the DKIM status %s on",
    async (status) => {
      const { fetchLike } = stub(() => json(identityBody(status)));
      expect(await getEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
        ok: true,
        identity: { dkimStatus: status },
      });
    },
  );

  it("is not verified for sending unless SES says so, whatever the DKIM status says", async () => {
    const { fetchLike } = stub(() =>
      json({ ...identityBody("SUCCESS"), VerifiedForSendingStatus: "true" }),
    );
    expect(await getEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
      ok: true,
      identity: { verifiedForSending: false },
    });
  });

  it("says ses_not_found for a domain that SES does not know", async () => {
    const { fetchLike } = stub(() =>
      json({ message: "x" }, 404, { "x-amzn-ErrorType": "NotFoundException" }),
    );
    expect(await getEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
      ok: false,
      error: { code: "ses_not_found" },
    });
  });

  it("refuses a bad domain without calling SES", async () => {
    const { fetchLike, requests } = stub(() => json(identityBody()));
    expect(await getEmailIdentity(config, "bad/domain", fetchLike)).toMatchObject({ ok: false });
    expect(requests).toEqual([]);
  });
});

describe("deleteEmailIdentity", () => {
  it("sends a signed DELETE and says ok", async () => {
    const { fetchLike, requests } = stub(() => json({}));
    expect(await deleteEmailIdentity(config, "mail.example.com", fetchLike)).toEqual({ ok: true });
    expect(requests[0]?.method).toBe("DELETE");
    expect(requests[0]?.url).toBe(
      "https://email.us-east-1.amazonaws.com/v2/email/identities/mail.example.com",
    );
  });

  it("says ok for a domain that SES does not know, so the call can be repeated", async () => {
    const { fetchLike } = stub(() =>
      json({ message: "x" }, 404, { "x-amzn-ErrorType": "NotFoundException" }),
    );
    expect(await deleteEmailIdentity(config, "mail.example.com", fetchLike)).toEqual({ ok: true });
  });

  it.each([
    [429, "TooManyRequestsException", "ses_throttled"],
    [403, "AccessDeniedException", "ses_auth"],
    [500, "InternalFailure", "ses_unavailable"],
  ])("keeps the error %s %s as %s", async (status, type, code) => {
    const { fetchLike } = stub(() => json({}, status, { "x-amzn-ErrorType": type }));
    expect(await deleteEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
      ok: false,
      error: { code },
    });
  });

  it("says ses_network when the request fails", async () => {
    const fetchLike: FetchLike = async () => {
      throw new Error("down");
    };
    expect(await deleteEmailIdentity(config, "mail.example.com", fetchLike)).toMatchObject({
      ok: false,
      error: { code: "ses_network" },
    });
  });
});
