import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildRawMime } from "./mime.js";
import {
  buildUnsubscribeLink,
  checkUnsubscribeSecrets,
  readUnsubscribeToken,
  type UnsubscribeConfig,
} from "./unsubscribe.js";

// Made-up values.
const config: UnsubscribeConfig = {
  baseUrl: "https://links.example.com",
  secret: "example-secret-0123456789-abcdefghijkl",
};
const otherSecret = "another-secret-9876543210-zyxwvutsrqpo";

// What follows /unsubscribe/ in a link.
const tokenOf = (link: string) =>
  link.slice(link.indexOf("/unsubscribe/") + "/unsubscribe/".length);

describe("buildUnsubscribeLink", () => {
  it("builds an https link on the tracking host with the message ID and a signature", async () => {
    const link = await buildUnsubscribeLink(config, "msg_example123");
    expect(link).toMatch(
      /^https:\/\/links\.example\.com\/unsubscribe\/msg_example123\.[A-Za-z0-9_-]{43}$/,
    );
  });

  it("signs with HMAC-SHA256 over the message ID, as an independent check calculates it", async () => {
    // Links in mail that is already sent must keep working, so this format must never change.
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    const expected = createHmac("sha256", config.secret)
      .update("unsubscribe:msg_example123")
      .digest("base64url");
    expect(token).toBe(`msg_example123.${expected}`);
  });

  it("holds no email address", async () => {
    const link = await buildUnsubscribeLink(config, "msg_example123");
    expect(link).not.toContain("@");
    expect(link).not.toContain("example.org");
  });

  it("gives the same link for the same message, so a retry builds the same email", async () => {
    expect(await buildUnsubscribeLink(config, "msg_example123")).toBe(
      await buildUnsubscribeLink(config, "msg_example123"),
    );
  });

  it("gives another message another signature, and another secret another signature", async () => {
    const one = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    const two = tokenOf(await buildUnsubscribeLink(config, "msg_example124"));
    const third = tokenOf(
      await buildUnsubscribeLink({ ...config, secret: otherSecret }, "msg_example123"),
    );
    expect(one.split(".")[1]).not.toBe(two.split(".")[1]);
    expect(one.split(".")[1]).not.toBe(third.split(".")[1]);
  });

  it("keeps a path in the tracking host, and ignores a slash at the end", async () => {
    for (const baseUrl of ["https://links.example.com/t", "https://links.example.com/t/"]) {
      const link = await buildUnsubscribeLink({ ...config, baseUrl }, "msg_example123");
      expect(link.startsWith("https://links.example.com/t/unsubscribe/msg_example123.")).toBe(true);
    }
  });

  it("uses whatever host the config gives, with none written into the code", async () => {
    const link = await buildUnsubscribeLink(
      { ...config, baseUrl: "https://track.example.org" },
      "msg_example123",
    );
    expect(link.startsWith("https://track.example.org/unsubscribe/")).toBe(true);
  });

  it("throws for a tracking host that is not https, or has more than a host and a path", async () => {
    for (const baseUrl of [
      "http://links.example.com",
      "links.example.com",
      "",
      "https://links.example.com/?a=1",
      "https://links.example.com/#top",
      "https://person:pass@links.example.com",
    ]) {
      await expect(buildUnsubscribeLink({ ...config, baseUrl }, "msg_example123")).rejects.toThrow(
        /base URL/,
      );
    }
  });

  it("throws for a secret that is too short, and does not put the secret in the error", async () => {
    const secret = "short-secret";
    const error = await buildUnsubscribeLink({ ...config, secret }, "msg_example123").catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toContain(secret);
    await expect(buildUnsubscribeLink({ ...config, secret: "" }, "msg_example123")).rejects.toThrow(
      /secret/,
    );
    // Exactly 32 characters is enough. 31 is not.
    await expect(
      buildUnsubscribeLink({ ...config, secret: "x".repeat(32) }, "msg_example123"),
    ).resolves.toContain("/unsubscribe/");
    await expect(
      buildUnsubscribeLink({ ...config, secret: "x".repeat(31) }, "msg_example123"),
    ).rejects.toThrow(/secret/);
  });

  it("throws for a message ID that is not one of ours", async () => {
    for (const id of ["", "msg.example", "msg/example", "reader@example.org", "x".repeat(65)]) {
      await expect(buildUnsubscribeLink(config, id)).rejects.toThrow(/message ID/);
    }
  });
});

describe("readUnsubscribeToken", () => {
  it("gives back the message ID for a link we built", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    expect(await readUnsubscribeToken(config, token)).toBe("msg_example123");
  });

  it("refuses a link made with another secret", async () => {
    const token = tokenOf(
      await buildUnsubscribeLink({ ...config, secret: otherSecret }, "msg_example123"),
    );
    expect(await readUnsubscribeToken(config, token)).toBeNull();
  });

  it("refuses a link whose message ID was changed, so nobody can pick another message", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    const signature = token.split(".")[1];
    expect(await readUnsubscribeToken(config, `msg_example124.${signature}`)).toBeNull();
  });

  it("refuses a link whose signature was changed in any one character", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    const [id, signature] = token.split(".") as [string, string];
    for (let i = 0; i < signature.length; i++) {
      const char = signature[i] === "A" ? "B" : "A";
      const changed = `${signature.slice(0, i)}${char}${signature.slice(i + 1)}`;
      expect(await readUnsubscribeToken(config, `${id}.${changed}`)).toBeNull();
    }
  });

  it("refuses a link that is cut short, or has more added", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    expect(await readUnsubscribeToken(config, token.slice(0, -1))).toBeNull();
    expect(await readUnsubscribeToken(config, `${token}A`)).toBeNull();
    expect(await readUnsubscribeToken(config, `${token}.${token}`)).toBeNull();
  });

  it.each([
    ["empty", ""],
    ["no signature", "msg_example123"],
    ["an empty signature", "msg_example123."],
    ["an empty message ID", ".AAAA"],
    ["a signature that is not base64", "msg_example123.***not base64***"],
    ["a message ID with a bad character", "msg/example.AAAA"],
    ["an email address", "reader@example.org"],
  ])("refuses %s", async (_label, token) => {
    expect(await readUnsubscribeToken(config, token)).toBeNull();
  });

  it("throws for a secret that is too short, as the builder does", async () => {
    await expect(readUnsubscribeToken({ secret: "short" }, "msg_example123.AAAA")).rejects.toThrow(
      /secret/,
    );
  });
});

describe("changing the secret", () => {
  // The first secret in these tests is the one the config above uses. Then it is replaced.
  const oldSecret = config.secret;
  const newSecret = otherSecret;
  const thirdSecret = "third-secret-5555555555-qqqqqqqqqqqq";
  const afterChange = { ...config, secret: newSecret, previousSecrets: [oldSecret] };

  it("still reads a link made with the old secret", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    expect(await readUnsubscribeToken(afterChange, token)).toBe("msg_example123");
  });

  it("signs new links with the newest secret, not an old one", async () => {
    const link = await buildUnsubscribeLink(afterChange, "msg_example123");
    const expected = createHmac("sha256", newSecret)
      .update("unsubscribe:msg_example123")
      .digest("base64url");
    expect(tokenOf(link)).toBe(`msg_example123.${expected}`);
    expect(link).toBe(
      await buildUnsubscribeLink({ ...config, secret: newSecret }, "msg_example123"),
    );
    // A config that has only the old secret cannot read it.
    expect(await readUnsubscribeToken(config, tokenOf(link))).toBeNull();
  });

  it("reads links from the new secret and the old secret in the same list", async () => {
    const oldToken = tokenOf(await buildUnsubscribeLink(config, "msg_old"));
    const newToken = tokenOf(await buildUnsubscribeLink(afterChange, "msg_new"));
    expect(await readUnsubscribeToken(afterChange, oldToken)).toBe("msg_old");
    expect(await readUnsubscribeToken(afterChange, newToken)).toBe("msg_new");
  });

  it("reads links from every old secret in the list, in any order", async () => {
    const first = tokenOf(await buildUnsubscribeLink(config, "msg_first"));
    const second = tokenOf(
      await buildUnsubscribeLink({ ...config, secret: thirdSecret }, "msg_second"),
    );
    for (const previousSecrets of [
      [oldSecret, thirdSecret],
      [thirdSecret, oldSecret],
    ]) {
      const list = { ...config, secret: newSecret, previousSecrets };
      expect(await readUnsubscribeToken(list, first)).toBe("msg_first");
      expect(await readUnsubscribeToken(list, second)).toBe("msg_second");
    }
  });

  it("refuses a link made with a secret that is not in the list", async () => {
    const token = tokenOf(await buildUnsubscribeLink({ ...config, secret: thirdSecret }, "msg_x"));
    expect(await readUnsubscribeToken(afterChange, token)).toBeNull();
  });

  it("stops reading an old secret once it is taken out of the list", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    expect(await readUnsubscribeToken(afterChange, token)).toBe("msg_example123");
    expect(await readUnsubscribeToken({ ...config, secret: newSecret }, token)).toBeNull();
    expect(
      await readUnsubscribeToken({ ...config, secret: newSecret, previousSecrets: [] }, token),
    ).toBeNull();
  });

  it("still refuses a changed message ID or signature with an old secret in the list", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    const signature = token.split(".")[1];
    expect(await readUnsubscribeToken(afterChange, `msg_example124.${signature}`)).toBeNull();
    expect(await readUnsubscribeToken(afterChange, token.slice(0, -1))).toBeNull();
    expect(await readUnsubscribeToken(afterChange, `${token}A`)).toBeNull();
  });

  it("works the same with no list, an empty list, or a list that is undefined", async () => {
    const token = tokenOf(await buildUnsubscribeLink(config, "msg_example123"));
    for (const previousSecrets of [undefined, []]) {
      expect(await readUnsubscribeToken({ ...config, previousSecrets }, token)).toBe(
        "msg_example123",
      );
      expect(
        await buildUnsubscribeLink({ ...config, previousSecrets }, "msg_example123"),
      ).toContain("/unsubscribe/msg_example123.");
    }
  });

  it("throws for an old secret that is too short, and never puts it in the error", async () => {
    const short = "short-old-secret";
    for (const run of [
      () =>
        buildUnsubscribeLink({ ...config, previousSecrets: [oldSecret, short] }, "msg_example123"),
      () => readUnsubscribeToken({ ...config, previousSecrets: [short] }, "msg_example123.AAAA"),
    ]) {
      const error = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/old unsubscribe secret/);
      expect((error as Error).message).not.toContain(short);
    }
    await expect(
      readUnsubscribeToken({ ...config, previousSecrets: [""] }, "msg_example123.AAAA"),
    ).rejects.toThrow(/secret/);
  });
});

describe("with the email builder", () => {
  it("puts the link in List-Unsubscribe with the one-click header, for a marketing email", async () => {
    const url = await buildUnsubscribeLink(config, "msg_example123");
    const result = buildRawMime({
      messageId: "msg_example123",
      stream: "marketing",
      from: "hello@verified.example.com",
      to: "reader@example.org",
      subject: "Our news",
      text: "Hello.",
      date: new Date("2026-12-22T05:07:04Z"),
      unsubscribe: { url },
    });
    if (!result.ok) throw new Error(`Expected a built email, got ${result.error.code}.`);
    expect(result.mime).toContain(`List-Unsubscribe: <${url}>\r\n`);
    expect(result.mime).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n");
    // The link in the header reads back to the same message.
    expect(await readUnsubscribeToken(config, tokenOf(url))).toBe("msg_example123");
  });
});

describe("checkUnsubscribeSecrets", () => {
  it("passes a long secret, with or without old secrets", () => {
    expect(() => checkUnsubscribeSecrets({ secret: config.secret })).not.toThrow();
    expect(() =>
      checkUnsubscribeSecrets({ secret: config.secret, previousSecrets: [otherSecret] }),
    ).not.toThrow();
  });

  it("throws for a short secret, and the message does not hold it", () => {
    const short = "too-short-0123456789";
    try {
      checkUnsubscribeSecrets({ secret: short });
      throw new Error("This should be refused.");
    } catch (error) {
      expect(String(error)).toContain("at least 32 characters");
      expect(String(error)).not.toContain(short);
    }
  });

  it("throws for a short old secret, and says it is an old one", () => {
    const short = "old-short-0123456789";
    try {
      checkUnsubscribeSecrets({ secret: config.secret, previousSecrets: [otherSecret, short] });
      throw new Error("This should be refused.");
    } catch (error) {
      expect(String(error)).toContain("An old unsubscribe secret");
      expect(String(error)).not.toContain(short);
    }
  });
});
