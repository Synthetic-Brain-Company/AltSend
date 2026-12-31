import { account, type Db, rateLimit, session, user, verification } from "@altsend/db";
import { generateId, type IdPrefix } from "@altsend/ids";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { AuthConfig } from "./settings.js";
import { ensureWorkspace } from "./workspace.js";

// The ID prefix of each Better Auth table (CLAUDE.md, Conventions).
const PREFIX_OF: Record<string, IdPrefix> = {
  user: "usr",
  session: "ses",
  account: "aut",
  verification: "vrf",
  rateLimit: "rlm",
};

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
// A sign-in lasts a week. Every day that it is used, it is renewed.
export const SESSION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_RENEW_SECONDS = 24 * 60 * 60;

export type CreateAuthOptions = {
  db: Db;
  config: AuthConfig;
  // The start of the cookie names. It is not a secret.
  cookiePrefix?: string;
};

// Makes the sign-in of the product (D-139). A person signs up and in with an email address and a
// password. Nothing here sends an email yet, so there is no email check and no reset by email.
//
// What is turned off on purpose:
//   - Telemetry. Nothing is sent to the makers of the library.
//   - Everything that needs an email. Those routes answer 404 (see `isAuthRoute` in the API).
export function createAuth(options: CreateAuthOptions) {
  const { db, config } = options;
  return betterAuth({
    secret: config.secret,
    baseURL: config.baseUrl,
    basePath: "/auth",
    trustedOrigins: config.trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification, rateLimit },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      // Nothing sends an email yet, so an address cannot be checked.
      requireEmailVerification: false,
      autoSignIn: true,
    },
    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
      updateAge: SESSION_RENEW_SECONDS,
    },
    // Slows down guessing of passwords. The count is in Postgres, not in memory, because a Worker
    // has many copies and each would count alone. It is not in KV: KV is slow to agree (CLAUDE.md).
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 3600, max: 10 },
      },
    },
    advanced: {
      cookiePrefix: options.cookiePrefix ?? "auth",
      useSecureCookies: config.baseUrl.startsWith("https://"),
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      database: {
        generateId: ({ model }) => {
          const prefix = PREFIX_OF[model];
          if (prefix === undefined) throw new Error(`No ID prefix for the table ${model}.`);
          return generateId(prefix);
        },
      },
    },
    telemetry: { enabled: false },
    databaseHooks: {
      user: {
        create: {
          after: async (created) => {
            await ensureWorkspace(db, { id: created.id, name: created.name });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
