import { type AnyColumn, sql } from "@altsend/db";
import type { ServiceError } from "./send-transactional.js";

// A list is read one page at a time. A cursor says where the last page stopped: a time and an ID
// (D-058). The customer treats it as a closed box and sends it back as it is. It holds no address
// and no text.
//
// The time is kept to the microsecond, as text, because Postgres keeps microseconds and a
// JavaScript date keeps only milliseconds. With milliseconds, a row between two
// milliseconds could be skipped or shown twice at a page edge.
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

// The SQL that reads a time column as that text.
export const timeText = (column: AnyColumn) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export function encodeCursor(time: string, id: string): string {
  const bytes = new TextEncoder().encode(`${time}|${id}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

// Reads a cursor back. It returns null for anything we did not make: not base64, a wrong shape, or
// an ID that is not one of ours. The ID pattern is the one for the list being read, so a cursor
// from the email list cannot be used on the contact list.
export function decodeCursor(
  cursor: string,
  idPattern: RegExp,
): { time: string; id: string } | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(cursor)) return null;
  let text: string;
  try {
    const base64 = cursor.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(binary, (char) => char.charCodeAt(0)),
    );
  } catch {
    return null;
  }
  const parts = text.split("|");
  const [time, id] = parts;
  if (parts.length !== 2 || time === undefined || id === undefined) return null;
  if (!TIME.test(time) || !idPattern.test(id)) return null;
  // The time must be a real moment. "2026-13-45" has the right shape and is not one.
  if (Number.isNaN(Date.parse(time.replace(/\d{3}Z$/, "Z")))) return null;
  return { time, id };
}

// How many rows a page holds when the caller does not say, and the most it may ask for.
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export type PageRequest =
  | { ok: true; limit: number; after: { time: string; id: string } | null }
  | { ok: false; error: ServiceError };

// Reads the limit and the cursor of a list request, the same way for every list (D-058). The ID
// pattern is the one for the list being read.
export function readPage(
  input: { limit?: number | undefined; cursor?: string | undefined },
  idPattern: RegExp,
): PageRequest {
  const limit = input.limit ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    return {
      ok: false,
      error: {
        code: "invalid_limit",
        message: `The limit must be a whole number from 1 to ${MAX_PAGE_SIZE}. Change it and try again.`,
        field: "limit",
      },
    };
  }
  if (input.cursor === undefined) return { ok: true, limit, after: null };
  const after = decodeCursor(input.cursor, idPattern);
  if (after === null) {
    return {
      ok: false,
      error: {
        code: "invalid_cursor",
        message:
          "This cursor is not valid. Send the nextCursor from the last page as it is, or leave it out to start again.",
        field: "cursor",
      },
    };
  }
  return { ok: true, limit, after };
}
