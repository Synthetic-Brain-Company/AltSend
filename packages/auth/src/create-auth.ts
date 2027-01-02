import {
  account,
  and,
  type Db,
  eq,
  gt,
  isNull,
  memberInvites,
  rateLimit,
  session,
  user,
  verification,
} from "@altsend/db";
import { generateId, type IdPrefix } from "@altsend/ids";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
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

// The two emails that sign-in sends (D-152). The door that builds sign-in gives these. Each one
// saves the email as system mail. The library never sends an email by itself.
export type AuthMail = {
  sendPasswordReset: (input: { to: string; link: string }) => Promise<void>;
  sendEmailCheck: (input: { to: string; link: string }) => Promise<void>;
};

export type CreateAuthOptions = {
  db: Db;
  config: AuthConfig;
  // The start of the cookie names. It is not a secret.
  cookiePrefix?: string;
  // Without this, there is no reset by email and no email check.
  mail?: AuthMail;
  // Runs work after the answer is sent, such as `ctx.waitUntil` in a Worker. Saving the email
  // runs there, so a request for an address that exists takes as long as one that does not
  // (D-152). Without it, the request waits for the work.
  runInBackground?: (work: Promise<unknown>) => void;
};

// Makes the sign-in of the product (D-139). A person signs up and in with an email address and a
// password. With `mail`, a person can also reset a password by email (D-152), and the setting
// `requireEmailCheck` makes a new person confirm their address first.
//
// What is turned off on purpose:
//   - Telemetry. Nothing is sent to the makers of the library.
//   - Everything else that needs an email. Those routes answer 404 (see `AUTH_ROUTES` in the API).
export function createAuth(options: CreateAuthOptions) {
  const { db, config, mail } = options;
  const requireEmailCheck = config.requireEmailCheck === true;
  // An email check with no way to send the email would lock every new person out. Fail now.
  if (requireEmailCheck && mail === undefined) {
    throw new Error("The email check needs system mail, and none is set up.");
  }
  // A fault in the mail never shows to the caller and never names an address.
  const deliver = async (send: () => Promise<void>): Promise<void> => {
    try {
      await send();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "auth_mail_failed",
          kind: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  };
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
      requireEmailVerification: requireEmailCheck,
      autoSignIn: true,
      ...(mail === undefined
        ? {}
        : {
            // The link works for one hour, once. A reset ends every other sign-in of the person.
            resetPasswordTokenExpiresIn: 60 * 60,
            revokeSessionsOnPasswordReset: true,
            sendResetPassword: async ({
              user: person,
              url,
            }: {
              user: { email: string };
              url: string;
            }) => deliver(() => mail.sendPasswordReset({ to: person.email, link: url })),
          }),
    },
    ...(requireEmailCheck && mail !== undefined
      ? {
          emailVerification: {
            sendOnSignUp: true,
            sendOnSignIn: true,
            autoSignInAfterVerification: true,
            expiresIn: 60 * 60,
            sendVerificationEmail: async ({
              user: person,
              url,
            }: {
              user: { email: string };
              url: string;
            }) => deliver(() => mail.sendEmailCheck({ to: person.email, link: url })),
          },
        }
      : {}),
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
        // A few asks an hour from one address. Each one is an email that we send.
        "/request-password-reset": { window: 3600, max: 5 },
        "/send-verification-email": { window: 3600, max: 5 },
      },
    },
    advanced: {
      cookiePrefix: options.cookiePrefix ?? "auth",
      useSecureCookies: config.baseUrl.startsWith("https://"),
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // The library turns its own address checks off when it runs in a test. They stay on here, so
      // a test sees what a customer sees (D-152).
      disableOriginCheck: false,
      ...(options.runInBackground === undefined
        ? {}
        : { backgroundTasks: { handler: options.runInBackground } }),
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
          // With invite-only sign-up (D-154), a person needs an open invite for their address. The
          // check is here, in the one place that makes a person, so no route can go around it.
          before: async (person: { email: string }) => {
            if (config.inviteOnlySignUp !== true) return;
            const email = person.email.trim().toLowerCase();
            const [open] = await db
              .select({ id: memberInvites.id })
              .from(memberInvites)
              .where(
                and(
                  eq(memberInvites.email, email),
                  isNull(memberInvites.acceptedAt),
                  isNull(memberInvites.revokedAt),
                  gt(memberInvites.expiresAt, new Date()),
                ),
              )
              .limit(1);
            if (!open) {
              throw new APIError("FORBIDDEN", {
                code: "SIGN_UP_CLOSED",
                message: "Sign-up is by invite only. Ask the owner of the team for an invite.",
              });
            }
          },
          after: async (created) => {
            await ensureWorkspace(db, { id: created.id, name: created.name });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
