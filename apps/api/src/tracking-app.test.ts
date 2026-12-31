import type { RecordEngagementInput } from "@altsend/core";
import { buildClickLink, buildOpenLink } from "@altsend/email";
import { describe, expect, it, vi } from "vitest";
import { createTrackingApp, type TrackingAppDeps } from "./tracking-app.js";

// Made-up values.
const config = {
  baseUrl: "https://links.example.com",
  secret: "example-secret-0123456789-abcdefghijkl",
};
const MESSAGE_ID = "msg_example123";
const TARGET = "https://shop.example.org/offer?a=1&b=2";
const NOW = new Date("2026-12-22T09:00:00.000Z");
const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);

type Saved = Omit<RecordEngagementInput, "machine">;

function makeApp(options: { fail?: "throw" | "refuse" } = {}) {
  const saved: Saved[] = [];
  const deps: TrackingAppDeps = {
    config: { secret: config.secret },
    now: () => NOW,
    record: async (input) => {
      if (options.fail === "throw") throw new Error("secret detail reader@example.org");
      saved.push(input);
      return { ok: options.fail !== "refuse" };
    },
  };
  return { app: createTrackingApp(deps), saved };
}

const openPath = async () => `/t/o/${tokenOf(await buildOpenLink(config, MESSAGE_ID))}`;
const clickPath = async (target = TARGET) =>
  `/t/c/${tokenOf((await buildClickLink(config, MESSAGE_ID, target)) ?? "")}`;

describe("GET /t/o/{token}", () => {
  it("answers with a one-pixel GIF and saves an open", async () => {
    const { app, saved } = makeApp();
    const res = await app.request(await openPath(), {
      headers: { "user-agent": "Example Browser/1.0" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/gif");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 6))).toBe("GIF89a");
    expect(saved).toEqual([
      {
        messageId: MESSAGE_ID,
        type: "opened",
        at: NOW,
        userAgent: "Example Browser/1.0",
        network: null,
      },
    ]);
  });

  it("is never cached and never leaks the address in a Referer header", async () => {
    const { app } = makeApp();
    const res = await app.request(await openPath());
    expect(res.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("saves a missing User-Agent as null", async () => {
    const { app, saved } = makeApp();
    await app.request(await openPath());
    expect(saved[0]?.userAgent).toBeNull();
  });

  it.each([
    ["a bad signature", "msg_example123.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["no signature", "msg_example123"],
    ["nonsense", "x"],
  ])("answers the picture and saves nothing for %s", async (_name, token) => {
    const { app, saved } = makeApp();
    const res = await app.request(`/t/o/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/gif");
    expect(saved).toEqual([]);
  });

  it("saves nothing for a click token", async () => {
    const { app, saved } = makeApp();
    const res = await app.request(`/t/o/${(await clickPath()).slice(5)}`);
    expect(res.status).toBe(200);
    expect(saved).toEqual([]);
  });

  it("saves nothing for a HEAD request, and answers the same", async () => {
    const { app, saved } = makeApp();
    const res = await app.request(await openPath(), { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(saved).toEqual([]);
  });

  it("still answers the picture when the save fails, and logs no detail", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const fail of ["throw", "refuse"] as const) {
      const { app } = makeApp({ fail });
      const res = await app.request(await openPath());
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/gif");
    }
    const logged = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).not.toContain("reader@example.org");
    expect(logged).not.toContain(MESSAGE_ID);
    log.mockRestore();
  });

  it.each(["POST", "PUT", "DELETE", "PATCH"])(
    "answers 405 to %s with an Allow header",
    async (method) => {
      const { app, saved } = makeApp();
      const res = await app.request(await openPath(), { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD");
      expect(saved).toEqual([]);
    },
  );
});

describe("GET /t/c/{token}", () => {
  it("saves a click and goes to the signed address, and nowhere else", async () => {
    const { app, saved } = makeApp();
    const res = await app.request(await clickPath(), {
      headers: { "user-agent": "Example Browser/1.0" },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(TARGET);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      messageId: MESSAGE_ID,
      type: "clicked",
      at: NOW,
      userAgent: "Example Browser/1.0",
    });
    expect(saved[0]?.linkKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it("is never cached and gives no Referer", async () => {
    const { app } = makeApp();
    const res = await app.request(await clickPath());
    expect(res.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("does not follow an address that the signature does not cover (no open redirect)", async () => {
    const { app, saved } = makeApp();
    const [id, , signature] = (await clickPath()).slice(5).split(".");
    const evil = btoa("https://evil.example.net/").replace(/=+$/, "");
    const res = await app.request(`/t/c/${id}.${evil}.${signature}`);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
    expect(saved).toEqual([]);
  });

  it.each(["x", "a.b.c", "msg_example123..x", ""])(
    "answers 404 for the token %j and saves nothing",
    async (token) => {
      const { app, saved } = makeApp();
      const res = await app.request(`/t/c/${token}`);
      expect(res.status).toBe(404);
      expect(saved).toEqual([]);
    },
  );

  it("saves nothing for a HEAD request, but still gives the same answer", async () => {
    const { app, saved } = makeApp();
    const res = await app.request(await clickPath(), { method: "HEAD" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(TARGET);
    expect(saved).toEqual([]);
  });

  it("still sends the person on when the save fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const fail of ["throw", "refuse"] as const) {
      const { app } = makeApp({ fail });
      const res = await app.request(await clickPath());
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(TARGET);
    }
    const logged = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).not.toContain("reader@example.org");
    expect(logged).not.toContain(TARGET);
    log.mockRestore();
  });

  it("answers 405 to other methods", async () => {
    const { app, saved } = makeApp();
    const res = await app.request(await clickPath(), { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
    expect(saved).toEqual([]);
  });
});

describe("other paths", () => {
  it("answers 404 in plain text", async () => {
    const { app } = makeApp();
    const res = await app.request("/t/x/abc");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store, max-age=0");
  });
});
