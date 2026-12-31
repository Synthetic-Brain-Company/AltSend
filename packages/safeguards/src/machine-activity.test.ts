import { describe, expect, it } from "vitest";
import {
  DEFAULT_MACHINE_MIN_SECONDS,
  DEFAULT_MACHINE_NETWORKS,
  isLikelyMachine,
  MAX_MACHINE_MIN_SECONDS,
  type MachineActivityConfig,
  readMachineActivityConfig,
} from "./machine-activity.js";

const config: MachineActivityConfig = { minSecondsAfterSend: 10, networks: ["apple"] };
const PERSON = {
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
  network: "Example Home ISP",
  secondsSinceSent: 3600,
};

describe("isLikelyMachine", () => {
  it("does not mark a person's browser, a long time after the send", () => {
    expect(isLikelyMachine(PERSON, config)).toBe(false);
  });

  it("does not mark a phone mail app", () => {
    expect(
      isLikelyMachine(
        {
          ...PERSON,
          userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148",
        },
        config,
      ),
    ).toBe(false);
  });

  it.each([null, "", "   "])("marks a request with no User-Agent (%j)", (userAgent) => {
    expect(isLikelyMachine({ ...PERSON, userAgent }, config)).toBe(true);
  });

  it.each([
    "Googlebot/2.1",
    "Mozilla/5.0 (compatible; bingbot/2.0)",
    "python-requests/2.31",
    "curl/8.0",
    "Wget/1.21",
    "Go-http-client/1.1",
    "Mozilla/5.0 HeadlessChrome/120",
    "Mimecast Link Scanner",
    "Microsoft Office SafeLinks Protection",
    "Proofpoint URL Defense",
    "Barracuda LinkProtect",
    "Slackbot-LinkExpanding 1.0",
    "WhatsApp link preview",
    "okhttp/4.9",
    "node-fetch/1.0",
    "Mozilla/5.0 (compatible; Zscaler)",
  ])("marks the User-Agent %s", (userAgent) => {
    expect(isLikelyMachine({ ...PERSON, userAgent }, config)).toBe(true);
  });

  it("marks a request from a mail privacy proxy network, whatever the case", () => {
    expect(isLikelyMachine({ ...PERSON, network: "Apple Inc." }, config)).toBe(true);
    expect(isLikelyMachine({ ...PERSON, network: "APPLE-ENGINEERING" }, config)).toBe(true);
    expect(isLikelyMachine({ ...PERSON, network: "Pineapple Hosting" }, config)).toBe(true);
  });

  it("does not mark an unknown network, and no network is not a sign", () => {
    expect(isLikelyMachine({ ...PERSON, network: null }, config)).toBe(false);
    expect(isLikelyMachine({ ...PERSON, network: "" }, config)).toBe(false);
  });

  it("uses the networks that it is given, not a fixed list", () => {
    expect(isLikelyMachine({ ...PERSON, network: "Apple Inc." }, { ...config, networks: [] })).toBe(
      false,
    );
    expect(
      isLikelyMachine({ ...PERSON, network: "Example Proxy" }, { ...config, networks: ["proxy"] }),
    ).toBe(true);
  });

  it("marks a request that comes too soon after the send, with the limit itself included", () => {
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: 0 }, config)).toBe(true);
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: 10 }, config)).toBe(true);
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: 10.5 }, config)).toBe(false);
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: 11 }, config)).toBe(false);
  });

  it("marks a request before the email was sent, or when the send time is not known", () => {
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: -5 }, config)).toBe(true);
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: null }, config)).toBe(true);
  });

  it("marks a request when the send time is not known, also with the speed check off", () => {
    const off = { ...config, minSecondsAfterSend: 0 };
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: null }, off)).toBe(true);
  });

  it("turns the speed check off with 0, even for a request before the send", () => {
    const off = { ...config, minSecondsAfterSend: 0 };
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: 1 }, off)).toBe(false);
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: 0 }, off)).toBe(false);
    expect(isLikelyMachine({ ...PERSON, secondsSinceSent: -1 }, off)).toBe(false);
  });
});

describe("readMachineActivityConfig", () => {
  it("gives the defaults when nothing is set", () => {
    expect(readMachineActivityConfig({})).toEqual({
      minSecondsAfterSend: DEFAULT_MACHINE_MIN_SECONDS,
      networks: DEFAULT_MACHINE_NETWORKS,
    });
    expect(readMachineActivityConfig({ minSeconds: "", networks: "" })).toEqual(
      readMachineActivityConfig({}),
    );
  });

  it("reads the two settings", () => {
    expect(
      readMachineActivityConfig({ minSeconds: "30", networks: " Apple, Google ,apple" }),
    ).toEqual({
      minSecondsAfterSend: 30,
      networks: ["apple", "google"],
    });
  });

  it("takes 0 and the most seconds", () => {
    expect(readMachineActivityConfig({ minSeconds: "0" }).minSecondsAfterSend).toBe(0);
    expect(
      readMachineActivityConfig({ minSeconds: String(MAX_MACHINE_MIN_SECONDS) })
        .minSecondsAfterSend,
    ).toBe(MAX_MACHINE_MIN_SECONDS);
  });

  it.each(["-1", "3601", "1.5", "ten", " 5", "5 ", "1e1", "99999999"])(
    "refuses the seconds %j and names the setting, not the value",
    (minSeconds) => {
      expect(() => readMachineActivityConfig({ minSeconds })).toThrow(
        /TRACKING_MACHINE_MIN_SECONDS/,
      );
      try {
        readMachineActivityConfig({ minSeconds });
      } catch (error) {
        expect(String(error)).not.toContain(`"${minSeconds}"`);
      }
    },
  );

  it.each([
    "apple,,google",
    ",",
    "a".repeat(61),
    Array.from({ length: 21 }, (_, i) => `n${i}`).join(","),
  ])("refuses the networks %j", (networks) => {
    expect(() => readMachineActivityConfig({ networks })).toThrow(/TRACKING_MACHINE_NETWORKS/);
  });

  it("takes 20 networks of 60 characters", () => {
    const names = Array.from({ length: 20 }, (_, i) => `${i}`.padStart(60, "n"));
    expect(readMachineActivityConfig({ networks: names.join(",") }).networks).toHaveLength(20);
  });
});
