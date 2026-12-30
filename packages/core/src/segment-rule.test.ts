import { describe, expect, it } from "vitest";
import {
  checkSegmentRule,
  listsOf,
  MAX_SEGMENT_CONDITIONS,
  ruleCondition,
  sameRule,
  savedRule,
} from "./segment-rule.js";

const LIST = `lst_${"a".repeat(24)}`;
const good = { conditions: [{ type: "list", listId: LIST }] };

function bad(input: unknown) {
  const result = checkSegmentRule(input);
  if (result.ok) throw new Error("This rule should be refused.");
  return result;
}

describe("checkSegmentRule", () => {
  it("accepts every kind of condition, and gives back a clean copy", () => {
    const result = checkSegmentRule({
      conditions: [
        { type: "list", listId: LIST },
        { type: "added", since: "2026-12-01T00:00:00Z", until: "2026-12-31T12:00:00.5+02:00" },
        { type: "attribute", name: "plan", op: "equals", value: "pro" },
        { type: "attribute", name: "plan", op: "not_equals", value: "free" },
        { type: "attribute", name: "city", op: "exists" },
        { type: "attribute", name: "city", op: "missing" },
        { type: "name", field: "firstName", op: "exists" },
        { type: "name", field: "lastName", op: "missing" },
      ],
    });
    expect(result).toEqual({
      ok: true,
      rule: {
        conditions: [
          { type: "list", listId: LIST },
          { type: "added", since: "2026-12-01T00:00:00.000Z", until: "2026-12-31T10:00:00.500Z" },
          { type: "attribute", name: "plan", op: "equals", value: "pro" },
          { type: "attribute", name: "plan", op: "not_equals", value: "free" },
          { type: "attribute", name: "city", op: "exists" },
          { type: "attribute", name: "city", op: "missing" },
          { type: "name", field: "firstName", op: "exists" },
          { type: "name", field: "lastName", op: "missing" },
        ],
      },
    });
  });

  it("accepts an added condition with only a since, or only an until", () => {
    const since = { conditions: [{ type: "added", since: "2026-12-01T00:00:00Z" }] };
    const until = { conditions: [{ type: "added", until: "2026-12-01T00:00:00Z" }] };
    expect(checkSegmentRule(since).ok).toBe(true);
    expect(checkSegmentRule(until).ok).toBe(true);
  });

  it.each([
    ["no object", "x", "rule"],
    ["a list instead of an object", [], "rule"],
    ["null", null, "rule"],
    ["a field that is not known", { conditions: good.conditions, extra: 1 }, "rule.extra"],
    ["no conditions field", {}, "rule.conditions"],
    ["an empty list of conditions", { conditions: [] }, "rule.conditions"],
    ["conditions that are not a list", { conditions: {} }, "rule.conditions"],
    [
      "too many conditions",
      { conditions: Array.from({ length: MAX_SEGMENT_CONDITIONS + 1 }, () => good.conditions[0]) },
      "rule.conditions",
    ],
    ["a condition that is not an object", { conditions: ["x"] }, "rule.conditions[0]"],
    ["a condition with no type", { conditions: [{}] }, "rule.conditions[0].type"],
    ["a type that is not known", { conditions: [{ type: "sql" }] }, "rule.conditions[0].type"],
    [
      "a list ID of the wrong shape",
      { conditions: [{ type: "list", listId: "lst_x" }] },
      "rule.conditions[0].listId",
    ],
    [
      "an ID of another kind",
      { conditions: [{ type: "list", listId: `tpl_${"a".repeat(24)}` }] },
      "rule.conditions[0].listId",
    ],
    [
      "an extra field on a list condition",
      { conditions: [{ type: "list", listId: LIST, x: 1 }] },
      "rule.conditions[0].x",
    ],
    ["an added condition with no time", { conditions: [{ type: "added" }] }, "rule.conditions[0]"],
    [
      "a time that is not a time",
      { conditions: [{ type: "added", since: "yesterday" }] },
      "rule.conditions[0].since",
    ],
    [
      "a time with no zone",
      { conditions: [{ type: "added", since: "2026-12-01T00:00:00" }] },
      "rule.conditions[0].since",
    ],
    [
      "a date that does not exist",
      { conditions: [{ type: "added", since: "2026-13-45T00:00:00Z" }] },
      "rule.conditions[0].since",
    ],
    [
      "an until before the since",
      {
        conditions: [
          { type: "added", since: "2026-12-02T00:00:00Z", until: "2026-12-01T00:00:00Z" },
        ],
      },
      "rule.conditions[0].until",
    ],
    [
      "an until that equals the since",
      {
        conditions: [
          { type: "added", since: "2026-12-01T00:00:00Z", until: "2026-12-01T00:00:00Z" },
        ],
      },
      "rule.conditions[0].until",
    ],
    [
      "a field name with a capital",
      { conditions: [{ type: "attribute", name: "Plan", op: "exists" }] },
      "rule.conditions[0].name",
    ],
    [
      "a field name that starts with a digit",
      { conditions: [{ type: "attribute", name: "1a", op: "exists" }] },
      "rule.conditions[0].name",
    ],
    [
      "a field name that is too long",
      { conditions: [{ type: "attribute", name: "a".repeat(41), op: "exists" }] },
      "rule.conditions[0].name",
    ],
    [
      "a field name with a quote",
      { conditions: [{ type: "attribute", name: "a'b", op: "exists" }] },
      "rule.conditions[0].name",
    ],
    [
      "an op that is not known",
      { conditions: [{ type: "attribute", name: "plan", op: "like", value: "p%" }] },
      "rule.conditions[0].op",
    ],
    [
      "an equals with no value",
      { conditions: [{ type: "attribute", name: "plan", op: "equals" }] },
      "rule.conditions[0].value",
    ],
    [
      "an empty value",
      { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "" }] },
      "rule.conditions[0].value",
    ],
    [
      "a long value",
      { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "x".repeat(501) }] },
      "rule.conditions[0].value",
    ],
    [
      "a value with a line break",
      { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "a\nb" }] },
      "rule.conditions[0].value",
    ],
    [
      "a value that is a number",
      { conditions: [{ type: "attribute", name: "plan", op: "equals", value: 5 }] },
      "rule.conditions[0].value",
    ],
    [
      "a value on an exists condition",
      { conditions: [{ type: "attribute", name: "plan", op: "exists", value: "x" }] },
      "rule.conditions[0].value",
    ],
    [
      "a name condition on a field that is not known",
      { conditions: [{ type: "name", field: "email", op: "exists" }] },
      "rule.conditions[0].field",
    ],
    [
      "a name condition with an equals op",
      { conditions: [{ type: "name", field: "firstName", op: "equals" }] },
      "rule.conditions[0].op",
    ],
  ])("refuses %s, and names the field", (_label, input, field) => {
    expect(bad(input).field).toBe(field);
  });

  it("names the second condition by its place in the list", () => {
    const second = { conditions: [good.conditions[0], { type: "list", listId: "x" }] };
    expect(bad(second).field).toBe("rule.conditions[1].listId");
  });

  it("never repeats a value that was sent, in the message", () => {
    const secret = "a-secret-value-123";
    for (const input of [
      { conditions: [{ type: "attribute", name: "plan", op: "equals", value: `${secret}\n` }] },
      { conditions: [{ type: "attribute", name: secret.toUpperCase(), op: "exists" }] },
      { conditions: [{ type: "list", listId: secret }] },
      { conditions: [{ type: "added", since: secret }] },
      { conditions: [{ type: secret }] },
      { conditions: [{ type: "list", listId: LIST, [secret]: 1 }] },
      { conditions: good.conditions, [secret]: 2 },
    ]) {
      const result = bad(input);
      expect(result.message).not.toContain(secret);
    }
  });
});

describe("listsOf and savedRule", () => {
  it("lists the lists that a rule names, with the place of each", () => {
    const rule = savedRule({
      conditions: [
        { type: "name", field: "firstName", op: "exists" },
        { type: "list", listId: LIST },
      ],
    });
    expect(listsOf(rule)).toEqual([{ index: 1, listId: LIST }]);
  });

  it("throws for a saved rule that is not valid, so a send never uses it", () => {
    expect(() => savedRule({ conditions: [] })).toThrow();
    expect(() => savedRule(null)).toThrow();
  });
});

// Walks a drizzle SQL object. The fixed text is in pieces that hold a list of strings. A value that
// was put into the template stays a plain value in the list: the database driver binds it later.
function parts(chunk: unknown, out: { text: string[]; params: unknown[] }): void {
  if (typeof chunk !== "object" || chunk === null) {
    out.params.push(chunk);
    return;
  }
  const node = chunk as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(node.queryChunks)) {
    for (const inner of node.queryChunks) parts(inner, out);
  } else if (Array.isArray(node.value) && node.value.every((item) => typeof item === "string")) {
    out.text.push(...node.value);
  }
}

describe("ruleCondition", () => {
  it("keeps every value out of the SQL text: each one is a parameter", () => {
    const attack = "x' or '1'='1";
    const condition = ruleCondition(
      savedRule({ conditions: [{ type: "attribute", name: "plan", op: "equals", value: attack }] }),
    );
    const found = { text: [] as string[], params: [] as unknown[] };
    parts(condition, found);
    expect(found.text.join(" ")).not.toContain("or '1'");
    expect(found.params).toContain(attack);
  });

  it("keeps a field name out of the SQL text too", () => {
    const condition = ruleCondition(
      savedRule({ conditions: [{ type: "attribute", name: "secret_field", op: "exists" }] }),
    );
    const found = { text: [] as string[], params: [] as unknown[] };
    parts(condition, found);
    expect(found.text.join(" ")).not.toContain("secret_field");
    expect(found.params).toContain("secret_field");
  });
});

describe("sameRule", () => {
  it("ignores the order of keys, and nothing else", () => {
    const a = { conditions: [{ type: "attribute", name: "plan", op: "equals", value: "pro" }] };
    const b = { conditions: [{ value: "pro", op: "equals", name: "plan", type: "attribute" }] };
    expect(sameRule(a, b)).toBe(true);
    expect(sameRule(a, { conditions: [{ ...b.conditions[0], value: "Pro" }] })).toBe(false);
    expect(sameRule(a, { conditions: [...a.conditions, ...a.conditions] })).toBe(false);
  });

  it("keeps the order of conditions, and treats a missing rule as only equal to a missing rule", () => {
    const one = { type: "list", listId: LIST };
    const two = { type: "name", field: "firstName", op: "exists" };
    expect(sameRule({ conditions: [one, two] }, { conditions: [two, one] })).toBe(false);
    expect(sameRule(null, undefined)).toBe(true);
    expect(sameRule(null, { conditions: [one] })).toBe(false);
  });
});
