import { and, contacts, type SQL, sql } from "@altsend/db";
import {
  ATTRIBUTE_KEY,
  MAX_ATTRIBUTE_KEY_LENGTH,
  MAX_ATTRIBUTE_VALUE_LENGTH,
} from "./contact-details.js";

// The rule of a segment (D-126): conditions on a contact, and a contact must meet all of them.
// This file checks a rule that came from outside, and turns a checked rule into a SQL condition on
// `contacts`. It reads no data and writes none. Every value goes into the SQL as a parameter, so a
// value in a rule can never become part of the query.
//
// A rule is JSON:
//   { "conditions": [
//       { "type": "list", "listId": "lst_..." },
//       { "type": "added", "since": "2026-12-01T00:00:00.000Z" },
//       { "type": "attribute", "name": "plan", "op": "equals", "value": "pro" },
//       { "type": "name", "field": "firstName", "op": "exists" }
//   ] }

export const MAX_SEGMENT_CONDITIONS = 10;

const LIST_ID = /^lst_[0-9A-Za-z]{24}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
const REFUSED = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
// A time in the form that the API uses: `2026-12-01T00:00:00.000Z`, or a date with a zone.
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

export type SegmentCondition =
  | { type: "list"; listId: string }
  // A contact that was added in a time range. `since` counts, `until` does not. At least one.
  | { type: "added"; since?: string; until?: string }
  | { type: "attribute"; name: string; op: "equals" | "not_equals"; value: string }
  | { type: "attribute"; name: string; op: "exists" | "missing" }
  | { type: "name"; field: "firstName" | "lastName"; op: "exists" | "missing" };

export type SegmentRule = { conditions: SegmentCondition[] };

export type RuleCheck =
  | { ok: true; rule: SegmentRule }
  // `message` is a plain sentence. It never repeats a value that was sent.
  | { ok: false; message: string; field: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type One =
  { ok: true; condition: SegmentCondition } | { ok: false; message: string; field: string };

function wrong(at: string, key: string | null, message: string): One {
  return { ok: false, message, field: key === null ? at : `${at}.${key}` };
}

// Says if the object has a key that is not in the list. A typo is never ignored in silence.
function unknownKey(value: Record<string, unknown>, known: readonly string[]): string | null {
  return Object.keys(value).find((key) => !known.includes(key)) ?? null;
}

function checkTime(value: unknown): string | null {
  if (typeof value !== "string" || !TIME.test(value)) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

function checkOne(input: unknown, at: string): One {
  if (!isObject(input)) return wrong(at, null, "A condition must be an object.");
  const type = input.type;
  if (type === "list") {
    const extra = unknownKey(input, ["type", "listId"]);
    if (extra !== null) return wrong(at, extra, "This field is not known for a list condition.");
    if (typeof input.listId !== "string" || !LIST_ID.test(input.listId)) {
      return wrong(at, "listId", "A list condition needs the ID of a list (lst_...).");
    }
    return { ok: true, condition: { type, listId: input.listId } };
  }
  if (type === "added") {
    const extra = unknownKey(input, ["type", "since", "until"]);
    if (extra !== null) return wrong(at, extra, "This field is not known for an added condition.");
    const condition: { type: "added"; since?: string; until?: string } = { type };
    for (const key of ["since", "until"] as const) {
      if (input[key] === undefined) continue;
      const time = checkTime(input[key]);
      if (time === null) {
        return wrong(at, key, "A time must look like 2026-12-01T00:00:00.000Z, with a zone.");
      }
      condition[key] = time;
    }
    if (condition.since === undefined && condition.until === undefined) {
      return wrong(at, null, "An added condition needs a since, an until, or both.");
    }
    if (
      condition.since !== undefined &&
      condition.until !== undefined &&
      condition.since >= condition.until
    ) {
      return wrong(at, "until", "The until time must be after the since time.");
    }
    return { ok: true, condition };
  }
  if (type === "attribute") {
    const extra = unknownKey(input, ["type", "name", "op", "value"]);
    if (extra !== null)
      return wrong(at, extra, "This field is not known for an attribute condition.");
    const name = input.name;
    if (
      typeof name !== "string" ||
      name.length > MAX_ATTRIBUTE_KEY_LENGTH ||
      !ATTRIBUTE_KEY.test(name)
    ) {
      return wrong(
        at,
        "name",
        `The name of a custom field is 1 to ${MAX_ATTRIBUTE_KEY_LENGTH} characters: lower case letters, digits and "_", starting with a letter.`,
      );
    }
    const op = input.op;
    if (op === "exists" || op === "missing") {
      if (input.value !== undefined) {
        return wrong(at, "value", `An "${op}" condition has no value. Remove it.`);
      }
      return { ok: true, condition: { type, name, op } };
    }
    if (op === "equals" || op === "not_equals") {
      const value = input.value;
      if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > MAX_ATTRIBUTE_VALUE_LENGTH ||
        REFUSED.test(value)
      ) {
        return wrong(
          at,
          "value",
          `The value is 1 to ${MAX_ATTRIBUTE_VALUE_LENGTH} characters of plain text, with no line breaks or control characters.`,
        );
      }
      return { ok: true, condition: { type, name, op, value } };
    }
    return wrong(at, "op", 'The op is "equals", "not_equals", "exists" or "missing".');
  }
  if (type === "name") {
    const extra = unknownKey(input, ["type", "field", "op"]);
    if (extra !== null) return wrong(at, extra, "This field is not known for a name condition.");
    const { field, op } = input;
    if (field !== "firstName" && field !== "lastName") {
      return wrong(at, "field", 'The field is "firstName" or "lastName".');
    }
    if (op !== "exists" && op !== "missing") {
      return wrong(at, "op", 'The op is "exists" or "missing".');
    }
    return { ok: true, condition: { type, field, op } };
  }
  return wrong(at, "type", 'The type is "list", "added", "attribute" or "name".');
}

// Checks a rule from outside and gives back the clean rule. A rule with no condition is refused:
// it would mean "everyone", and a broadcast with no segment already means that.
export function checkSegmentRule(input: unknown): RuleCheck {
  if (!isObject(input)) {
    return {
      ok: false,
      message: "The rule must be an object with a list of conditions.",
      field: "rule",
    };
  }
  const extra = unknownKey(input, ["conditions"]);
  if (extra !== null) {
    return { ok: false, message: "This field is not known in a rule.", field: `rule.${extra}` };
  }
  const list = input.conditions;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_SEGMENT_CONDITIONS) {
    return {
      ok: false,
      message: `A rule has 1 to ${MAX_SEGMENT_CONDITIONS} conditions.`,
      field: "rule.conditions",
    };
  }
  const conditions: SegmentCondition[] = [];
  for (const [index, item] of list.entries()) {
    const one = checkOne(item, `rule.conditions[${index}]`);
    if (!one.ok) return one;
    conditions.push(one.condition);
  }
  return { ok: true, rule: { conditions } };
}

// The IDs of the lists that a rule names, so a caller can check that they are in the account.
export function listsOf(rule: SegmentRule): { index: number; listId: string }[] {
  const found: { index: number; listId: string }[] = [];
  for (const [index, condition] of rule.conditions.entries()) {
    if (condition.type === "list") found.push({ index, listId: condition.listId });
  }
  return found;
}

function one(condition: SegmentCondition): SQL {
  switch (condition.type) {
    case "list":
      return sql`exists (
        select 1 from list_members lm
        where lm.account_id = ${contacts.accountId}
          and lm.contact_id = ${contacts.id}
          and lm.list_id = ${condition.listId}
      )`;
    case "added": {
      const parts: SQL[] = [];
      if (condition.since !== undefined) {
        parts.push(sql`${contacts.createdAt} >= ${condition.since}::timestamptz`);
      }
      if (condition.until !== undefined) {
        parts.push(sql`${contacts.createdAt} < ${condition.until}::timestamptz`);
      }
      return sql.join(parts, sql` and `);
    }
    case "attribute": {
      const field = sql`(${contacts.attributes} ->> ${condition.name}::text)`;
      if (condition.op === "equals") return sql`${field} = ${condition.value}`;
      if (condition.op === "not_equals") return sql`${field} is distinct from ${condition.value}`;
      return condition.op === "exists" ? sql`${field} is not null` : sql`${field} is null`;
    }
    case "name": {
      const column = condition.field === "firstName" ? contacts.firstName : contacts.lastName;
      return condition.op === "exists" ? sql`${column} is not null` : sql`${column} is null`;
    }
  }
}

// The SQL for a rule. A contact is in the segment when every condition is true.
export function ruleCondition(rule: SegmentRule): SQL | undefined {
  return and(...rule.conditions.map((condition) => sql`(${one(condition)})`));
}

// Reads a rule that was saved before. We saved it after a check, so this should always work. If a
// saved rule is not valid, this throws: a send must never go to an audience that we cannot read.
export function savedRule(value: unknown): SegmentRule {
  const checked = checkSegmentRule(value);
  if (!checked.ok) throw new Error("A saved segment rule is not valid.");
  return checked.rule;
}

// The text of a rule with its keys in a fixed order. Postgres keeps JSON keys in its own order, so
// two rules with the same meaning can be written in two orders. This puts them in one.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, inner]) => `${JSON.stringify(key)}:${stable(inner)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// True when two rules say the same thing. A missing rule (`null`) only equals a missing rule.
export function sameRule(a: unknown, b: unknown): boolean {
  return stable(a ?? null) === stable(b ?? null);
}
