import {
  API_KEY_SCOPES,
  DEFAULT_AUTO_PAUSE_RATES,
  DEFAULT_AUTO_PAUSE_SAMPLES,
  DEFAULT_PAGE_SIZE,
  IMPORT_APPROVAL_THRESHOLD,
  MAX_BROADCAST_HTML_LENGTH,
  MAX_BROADCAST_NAME_LENGTH,
  MAX_BROADCAST_SUBJECT_LENGTH,
  MAX_BROADCAST_TEXT_LENGTH,
  MAX_BULK_ADDRESSES,
  MAX_CONSENT_NOTE_LENGTH,
  MAX_DAILY_WRITE_LIMIT,
  MAX_EMAIL_LENGTH,
  MAX_IMPORT_CONTACTS,
  MAX_KEY_NAME_LENGTH,
  MAX_LIST_ADD,
  MAX_LIST_NAME_LENGTH,
  MAX_PAGE_SIZE,
  MAX_STATS_WINDOW_DAYS,
} from "@altsend/core";
import { z } from "zod";
import { type ApiErrorCode, statusFor } from "../errors.js";
import { type ContractRoute, errorsOf, ROUTES } from "./routes.js";
import { ERROR_TEXT, SCOPE_TEXT, TERMS } from "./text.js";

// Builds the contract bundle that the docs site copies (D-120, altsend-docs docs/SYNC.md). It
// reads code only: no database, no network and no setting.

type Json = { [name: string]: unknown };

// JSON Schema as zod writes it, without the parts that would mislead a reader of the docs: the
// long pattern behind a time, the bounds of a JavaScript number, and "no other fields" on an
// answer, because new fields may be added to an answer.
function clean(value: unknown, answer: boolean): unknown {
  if (Array.isArray(value)) return value.map((item) => clean(item, answer));
  if (value === null || typeof value !== "object") return value;
  const found = value as Json;
  const out: Json = {};
  for (const [name, item] of Object.entries(found)) {
    if (name === "$schema") continue;
    if (name === "pattern" && found.format === "date-time") continue;
    if ((name === "minimum" || name === "maximum") && Math.abs(Number(item)) >= 2 ** 53 - 1)
      continue;
    if (answer && name === "additionalProperties" && item === false) continue;
    out[name] = clean(item, answer);
  }
  return out;
}

const requestSchema = (schema: z.ZodType) =>
  clean(z.toJSONSchema(schema, { io: "input" }), false) as Json;
const answerSchema = (schema: z.ZodType) => clean(z.toJSONSchema(schema), true) as Json;

function parameters(route: ContractRoute): Json[] {
  const found: Json[] = [...route.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
  if (route.query) {
    const schema = requestSchema(route.query);
    const required = (schema.required ?? []) as string[];
    for (const [name, field] of Object.entries((schema.properties ?? {}) as Json)) {
      found.push({ name, in: "query", required: required.includes(name), schema: field });
    }
  }
  if (route.idempotencyKey) {
    found.push({
      name: "Idempotency-Key",
      in: "header",
      required: false,
      description: "Send the same key again to make a safe retry. Visible characters, no spaces.",
      schema: { type: "string", minLength: 1, maxLength: 255 },
    });
  }
  return found;
}

function responses(route: ContractRoute): Json {
  const out: Json = {};
  for (const answer of route.answers) {
    out[String(answer.status)] = {
      description: answer.when ?? "Success.",
      content: { "application/json": { schema: answerSchema(answer.body) } },
    };
  }
  const byStatus = new Map<number, ApiErrorCode[]>();
  for (const code of errorsOf(route)) {
    const status = statusFor(code);
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }
  for (const [status, codes] of byStatus) {
    out[String(status)] = {
      description: codes.map((code) => `\`${code}\`: ${ERROR_TEXT[code][0]}`).join(" "),
      content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
    };
  }
  return out;
}

// Three calls have a name that is too short to stand alone.
const OPERATION_IDS: Record<string, string> = {
  send: "sendEmail",
  get: "getEmail",
  list: "listEmails",
};

function operation(route: ContractRoute): Json {
  const params = parameters(route);
  return {
    operationId: OPERATION_IDS[route.deps] ?? route.deps,
    summary: route.summary,
    tags: [route.path.split("/")[2]],
    "x-altsend-status": "live",
    "x-altsend-scopes": route.scopes,
    // A route for a signed-in person is called with the cookie of the sign-in, never with a key.
    ...(route.roles ? { security: [{ session: [] }], "x-altsend-roles": route.roles } : {}),
    // A signed-in person may read this route too, with the cookie (D-141).
    ...(route.personRead
      ? { security: [{ apiKey: [] }, { session: [] }], "x-altsend-person-read": true }
      : {}),
    // A signed-in person may change this route too, with the cookie and the scopes of the role
    // (D-146).
    ...(route.personWrite
      ? { security: [{ apiKey: [] }, { session: [] }], "x-altsend-person-write": true }
      : {}),
    ...(route.moreScopes
      ? {
          "x-altsend-conditional-scopes": route.moreScopes.map(({ scope, when }) => ({
            scope,
            when,
          })),
        }
      : {}),
    "x-altsend-errors": errorsOf(route),
    ...(params.length > 0 ? { parameters: params } : {}),
    ...(route.body
      ? {
          requestBody: {
            required: true,
            content: { "application/json": { schema: requestSchema(route.body) } },
          },
        }
      : {}),
    responses: responses(route),
  };
}

function openapi(): Json {
  const paths: Record<string, Json> = {};
  for (const route of ROUTES) {
    paths[route.path] = { ...paths[route.path], [route.method]: operation(route) };
  }
  return {
    openapi: "3.1.0",
    info: { title: "AltSend API", version: "1" },
    security: [{ apiKey: [] }],
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer" },
        session: {
          type: "apiKey",
          in: "cookie",
          name: "session",
          description:
            "The cookie of a person who is signed in. The dashboard uses it. Agents use an API key.",
        },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                field: { type: "string" },
              },
            },
          },
        },
      },
    },
  };
}

export function buildContract(): Record<string, unknown> {
  return {
    "openapi.json": openapi(),
    "errors.json": {
      errors: (Object.keys(ERROR_TEXT) as ApiErrorCode[]).map((code) => ({
        code,
        status: statusFor(code),
        meaning: ERROR_TEXT[code][0],
        action: ERROR_TEXT[code][1],
      })),
    },
    "scopes.json": {
      scopes: API_KEY_SCOPES.map((scope) => ({ scope, allows: SCOPE_TEXT[scope] })),
    },
    // There is no MCP server yet: packages/mcp is empty. A test fails when that changes.
    "mcp-tools.json": { tools: [] },
    "limits.json": {
      pageSize: { default: DEFAULT_PAGE_SIZE, max: MAX_PAGE_SIZE },
      emailAddressLength: MAX_EMAIL_LENGTH,
      idempotencyKeyLength: 255,
      keyNameLength: MAX_KEY_NAME_LENGTH,
      keyDailyWriteLimitMax: MAX_DAILY_WRITE_LIMIT,
      contactsPerImport: MAX_IMPORT_CONTACTS,
      importContactsWithoutApproval: IMPORT_APPROVAL_THRESHOLD,
      addressesPerBulkCall: MAX_BULK_ADDRESSES,
      contactsPerListAdd: MAX_LIST_ADD,
      consentNoteLength: MAX_CONSENT_NOTE_LENGTH,
      listNameLength: MAX_LIST_NAME_LENGTH,
      broadcastNameLength: MAX_BROADCAST_NAME_LENGTH,
      broadcastSubjectLength: MAX_BROADCAST_SUBJECT_LENGTH,
      broadcastTextLength: MAX_BROADCAST_TEXT_LENGTH,
      broadcastHtmlLength: MAX_BROADCAST_HTML_LENGTH,
      statsWindowDays: MAX_STATS_WINDOW_DAYS,
      autoPause: { ...DEFAULT_AUTO_PAUSE_RATES, ...DEFAULT_AUTO_PAUSE_SAMPLES },
    },
    "glossary.json": {
      terms: TERMS.map(([term, meaning]) => ({ term, meaning })),
    },
  };
}
