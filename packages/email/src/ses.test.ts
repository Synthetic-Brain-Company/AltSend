import { describe, expect, it } from "vitest";
import { buildRawMime } from "./mime.js";
import { type FetchLike, MESSAGE_ID_TAG, type SesConfig, sendRawEmail } from "./ses.js";

// Made-up values. No test calls SES.
const config: SesConfig = {
  region: "us-east-1",
  accessKeyId: "test-access-key-id",
  secretAccessKey: "test-secret-access-key",
  configurationSetName: "example-events",
};

const built = buildRawMime({
  messageId: "msg_example123",
  stream: "transactional",
  from: "hello@verified.example.com",
  to: "reader@example.org",
  subject: "Your receipt",
  text: "Thanks for your order.",
  date: new Date("2026-12-22T05:07:04Z"),
});
if (!built.ok) throw new Error("Test setup failed.");
const input = { mime: built.mime, messageId: "msg_example123" };

// A stand-in for fetch. It keeps every request it gets and answers with one response.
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

describe("sendRawEmail", () => {
  describe("the request", () => {
    it("posts one signed request to the SES v2 send endpoint", async () => {
      const { fetchLike, requests } = stub(() => json({ MessageId: "ses-abc" }));
      const result = await sendRawEmail(config, input, fetchLike);
      expect(result).toEqual({ ok: true, sesMessageId: "ses-abc" });
      expect(requests).toHaveLength(1);
      const request = requests[0];
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe("https://email.us-east-1.amazonaws.com/v2/email/outbound-emails");
      const auth = request?.headers.get("authorization") ?? "";
      expect(auth).toMatch(
        /^AWS4-HMAC-SHA256 Credential=test-access-key-id\/\d{8}\/us-east-1\/ses\/aws4_request, /,
      );
      expect(request?.headers.get("x-amz-date")).toMatch(/^\d{8}T\d{6}Z$/);
    });

    it("sends the raw email as base64 with our message ID as a tag", async () => {
      const { fetchLike, requests } = stub(() => json({ MessageId: "ses-abc" }));
      await sendRawEmail(config, input, fetchLike);
      const body = (await requests[0]?.json()) as {
        Content: { Raw: { Data: string } };
        EmailTags: { Name: string; Value: string }[];
        ConfigurationSetName: string;
      };
      expect(Buffer.from(body.Content.Raw.Data, "base64").toString("utf-8")).toBe(built.mime);
      expect(body.EmailTags).toEqual([{ Name: MESSAGE_ID_TAG, Value: "msg_example123" }]);
      expect(body.ConfigurationSetName).toBe("example-events");
    });

    it("leaves out the configuration set when none is set", async () => {
      const { fetchLike, requests } = stub(() => json({ MessageId: "ses-abc" }));
      const { configurationSetName: _unused, ...withoutSet } = config;
      await sendRawEmail(withoutSet, input, fetchLike);
      const body = (await requests[0]?.json()) as Record<string, unknown>;
      expect(body).not.toHaveProperty("ConfigurationSetName");
    });

    it("signs the session token when one is set", async () => {
      const { fetchLike, requests } = stub(() => json({ MessageId: "ses-abc" }));
      await sendRawEmail({ ...config, sessionToken: "test-session-token" }, input, fetchLike);
      expect(requests[0]?.headers.get("x-amz-security-token")).toBe("test-session-token");
    });

    it("never puts the secret key on the request", async () => {
      const { fetchLike, requests } = stub(() => json({ MessageId: "ses-abc" }));
      await sendRawEmail(config, input, fetchLike);
      const request = requests[0];
      const headers = JSON.stringify([...(request?.headers.entries() ?? [])]);
      expect(headers).not.toContain("test-secret-access-key");
      expect(await request?.text()).not.toContain("test-secret-access-key");
    });

    it("refuses a region that is not a real region name, and sends nothing", async () => {
      const { fetchLike, requests } = stub(() => json({ MessageId: "x" }));
      for (const region of ["", "evil.example.net/", "us-east-1.example.net#", "US-EAST-1"]) {
        const result = await sendRawEmail({ ...config, region }, input, fetchLike);
        expect(result).toMatchObject({
          ok: false,
          error: { code: "ses_invalid_request", retryable: false, maybeSent: false },
        });
      }
      expect(requests).toHaveLength(0);
    });

    it("refuses a bad message ID, and sends nothing", async () => {
      const { fetchLike, requests } = stub(() => json({ MessageId: "x" }));
      const result = await sendRawEmail(config, { ...input, messageId: "msg x" }, fetchLike);
      expect(result).toMatchObject({ ok: false, error: { code: "ses_invalid_request" } });
      expect(requests).toHaveLength(0);
    });
  });

  describe("answers", () => {
    const cases: {
      name: string;
      response: () => Response;
      expected: Record<string, unknown>;
    }[] = [
      {
        name: "throttling by status 429",
        response: () => json({ message: "Slow down" }, 429),
        expected: { code: "ses_throttled", retryable: true, maybeSent: false, httpStatus: 429 },
      },
      {
        name: "throttling by error name, read from the header",
        response: () =>
          json({}, 400, { "x-amzn-ErrorType": "TooManyRequestsException:http://internal" }),
        expected: {
          code: "ses_throttled",
          retryable: true,
          errorType: "TooManyRequestsException",
        },
      },
      {
        name: "bad credentials",
        response: () =>
          json({ message: "bad" }, 403, { "x-amzn-ErrorType": "InvalidSignatureException" }),
        expected: {
          code: "ses_auth",
          retryable: false,
          maybeSent: false,
          errorType: "InvalidSignatureException",
        },
      },
      {
        name: "a refused email, with the error name read from the body",
        response: () => json({ __type: "com.amazon.ses#MessageRejected", message: "no" }, 400),
        expected: {
          code: "ses_rejected",
          retryable: false,
          maybeSent: false,
          httpStatus: 400,
          errorType: "MessageRejected",
        },
      },
      {
        name: "an account that SES paused",
        response: () => json({}, 400, { "x-amzn-ErrorType": "SendingPausedException" }),
        expected: { code: "ses_rejected", retryable: false, errorType: "SendingPausedException" },
      },
      {
        name: "a server error, which may have taken the email",
        response: () => json({}, 503),
        expected: { code: "ses_unavailable", retryable: true, maybeSent: true, httpStatus: 503 },
      },
      {
        name: "an error with no readable body",
        response: () => new Response("<html>oops</html>", { status: 400 }),
        expected: { code: "ses_rejected", retryable: false, httpStatus: 400 },
      },
    ];

    for (const { name, response, expected } of cases) {
      it(`reports ${name}`, async () => {
        const { fetchLike } = stub(response);
        const result = await sendRawEmail(config, input, fetchLike);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error).toMatchObject(expected);
      });
    }

    it("reports a success with no message ID as a bad answer that may have sent", async () => {
      const { fetchLike } = stub(() => json({}));
      const result = await sendRawEmail(config, input, fetchLike);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "ses_bad_response", retryable: false, maybeSent: true },
      });
    });

    it("reports a success that is not JSON the same way", async () => {
      const { fetchLike } = stub(() => new Response("ok", { status: 200 }));
      const result = await sendRawEmail(config, input, fetchLike);
      expect(result).toMatchObject({ ok: false, error: { code: "ses_bad_response" } });
    });

    it("reports a network failure as retryable and maybe sent", async () => {
      const result = await sendRawEmail(config, input, async () => {
        throw new TypeError("fetch failed for reader@example.org");
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: "ses_network", retryable: true, maybeSent: true },
      });
    });

    it("never retries by itself, even after a server error", async () => {
      const { fetchLike, requests } = stub(() => json({}, 500));
      await sendRawEmail(config, input, fetchLike);
      expect(requests).toHaveLength(1);
    });

    it("never passes on SES's own text, an address or a key", async () => {
      const { fetchLike } = stub(() =>
        json(
          {
            __type: "MessageRejected",
            message: "Email address is not verified: reader@example.org test-secret-access-key",
          },
          400,
        ),
      );
      const result = await sendRawEmail(config, input, fetchLike);
      const text = JSON.stringify(result);
      expect(text).not.toContain("reader@example.org");
      expect(text).not.toContain("test-secret-access-key");
      expect(text).not.toContain("not verified");
    });

    it("drops an error name that is not a plain name", async () => {
      const { fetchLike } = stub(() =>
        json({}, 400, { "x-amzn-ErrorType": "Bad name with reader@example.org" }),
      );
      const result = await sendRawEmail(config, input, fetchLike);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).not.toHaveProperty("errorType");
      expect(JSON.stringify(result)).not.toContain("reader@example.org");
    });
  });
});
