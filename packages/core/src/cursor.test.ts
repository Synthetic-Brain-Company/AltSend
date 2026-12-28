import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "./cursor.js";

const ID = /^msg_[0-9A-Za-z]{24}$/;
const TIME = "2026-12-22T09:00:00.123456Z";
const MESSAGE = "msg_abcdefghijklmnopqrstuvwx";
const toCursor = (text: string) =>
  btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

describe("cursor", () => {
  it("gives back the time and the ID it was made from", () => {
    expect(decodeCursor(encodeCursor(TIME, MESSAGE), ID)).toEqual({ time: TIME, id: MESSAGE });
  });

  it("keeps all six digits of the time", () => {
    expect(decodeCursor(encodeCursor("2026-12-22T09:00:00.000001Z", MESSAGE), ID)?.time).toBe(
      "2026-12-22T09:00:00.000001Z",
    );
  });

  it("uses only characters that are safe in a URL, with no padding", () => {
    for (let i = 0; i < 40; i++) {
      const cursor = encodeCursor(
        TIME,
        `msg_${"abcdefghijklmnopqrstuvwxyz".slice(0, i % 24)}${"Z".repeat(24 - (i % 24))}`,
      );
      expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it("holds no address and no readable text from outside", () => {
    expect(atob(encodeCursor(TIME, MESSAGE).replaceAll("-", "+").replaceAll("_", "/"))).toBe(
      `${TIME}|${MESSAGE}`,
    );
  });

  it.each([
    ["an empty text", ""],
    ["text that is not base64", "not a cursor!"],
    ["a cursor that is too long", "A".repeat(201)],
    ["base64 with padding", `${encodeCursor(TIME, MESSAGE)}==`],
    ["no separator", toCursor(`${TIME}${MESSAGE}`)],
    ["two separators", toCursor(`${TIME}|${MESSAGE}|x`)],
    ["a time with milliseconds only", toCursor(`2026-12-22T09:00:00.123Z|${MESSAGE}`)],
    ["a time with four digits after the point", toCursor(`2026-12-22T09:00:00.1234Z|${MESSAGE}`)],
    ["a time with five digits after the point", toCursor(`2026-12-22T09:00:00.12345Z|${MESSAGE}`)],
    [
      "a time with seven digits after the point",
      toCursor(`2026-12-22T09:00:00.1234567Z|${MESSAGE}`),
    ],
    ["standard base64, with its padding", btoa(`${TIME}|${MESSAGE}`)],
    ["a time with no zone", toCursor(`2026-12-22T09:00:00.123456|${MESSAGE}`)],
    ["a time that is not a moment", toCursor(`2026-13-45T09:00:00.123456Z|${MESSAGE}`)],
    ["an ID of another kind", toCursor(`${TIME}|ctc_abcdefghijklmnopqrstuvwx`)],
    ["an ID that is too short", toCursor(`${TIME}|msg_short`)],
    ["an ID with a space", toCursor(`${TIME}|msg_abcdefghijklmnopqrstuvw `)],
    ["bytes that are not text", "_-8"],
  ])("refuses %s", (_name, cursor) => {
    expect(decodeCursor(cursor, ID)).toBeNull();
  });

  it("refuses a cursor made for another list", () => {
    expect(decodeCursor(encodeCursor(TIME, "ctc_abcdefghijklmnopqrstuvwx"), ID)).toBeNull();
  });
});
