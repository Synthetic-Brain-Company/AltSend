import {
  type AuthMail,
  type AuthSettings,
  createAuth,
  personFromRequest,
  readAuthSettings,
} from "@altsend/auth";
import {
  acceptInviteAs,
  addDomainAs,
  addListContactsAs,
  approveApprovalAs,
  authenticateApiKey,
  blockAddressAs,
  blockAddressesAs,
  cancelBroadcastAs,
  changeContactDetailsAs,
  changeKeyAs,
  changeMemberRoleAs,
  countSegmentAs,
  createBroadcastDraftAs,
  createKeyAs,
  createListAs,
  createR2BodyStore,
  createSegmentAs,
  createSenderAs,
  createTemplateAs,
  deleteContactAs,
  deleteListAs,
  deleteSegmentAs,
  deleteSenderAs,
  deleteTemplateAs,
  discardBroadcastAs,
  duplicateBroadcastAs,
  emailCheckMail,
  findUnsubscribeTarget,
  getAccountAs,
  getActivityEntryAs,
  getApprovalAs,
  getBroadcastAs,
  getBroadcastResultsAs,
  getContactAs,
  getDomainAs,
  getDomainRecordsAs,
  getEventAs,
  getKeyAs,
  getLimitsAs,
  getListAs,
  getMessageAs,
  getPauseAs,
  getSegmentAs,
  getSenderAs,
  getSendingAs,
  getStatsAs,
  getStreamsAs,
  getSuppressionAs,
  getTemplateAs,
  getUsageAs,
  type InviteMemberInput,
  importContactsAs,
  inviteMemberAs,
  liftPauseAs,
  listApprovalsAs,
  listBroadcastsAs,
  listConsentsAs,
  listContactListsAs,
  listContactsAs,
  listDomainsAs,
  listInvitesAs,
  listKeysAs,
  listListContactsAs,
  listListsAs,
  listMessagesAs,
  listMyAccounts,
  listPausesAs,
  listSegmentsAs,
  listSendersAs,
  listSuppressionsAs,
  listTeamMembersAs,
  listTemplatesAs,
  mergeContactsAs,
  type PersonCaller,
  passwordResetMail,
  pauseKeyAs,
  previewBroadcastAs,
  previewTemplateAs,
  pullBackSendTimeAs,
  readActivityAs,
  readMarketingCeiling,
  recordEngagement,
  rejectApprovalAs,
  removeDomainAs,
  removeListContactAs,
  removeMemberAs,
  renameListAs,
  renameSenderAs,
  requestBroadcastSendAs,
  revokeInviteAs,
  revokeKeyAs,
  rotateKeyAs,
  type SystemMailConfig,
  scheduleBroadcastAs,
  searchEventsAs,
  sendBroadcastAs,
  sendSystemMail,
  sendTransactionalAs,
  teamInviteMail,
  unsubscribeByMessage,
  unsubscribeContactAs,
  unsubscribeContactsAs,
  updateBroadcastDraftAs,
  updateSegmentAs,
  updateTemplateAs,
  upsertContactAs,
  verifyDomainAs,
  withdrawApprovalAs,
  withdrawOwnApprovalAsPerson,
} from "@altsend/core";
import { createDb, type Db } from "@altsend/db";
import { isTestEnvironment } from "@altsend/email";
import { type ApiSettings, readApiSettings } from "./api-settings.js";
import { createApp, type InviteDoorResult } from "./app.js";
import { createAuthApp } from "./auth-app.js";
import { createDomainIdentityClient, type DomainIdentitySettings } from "./domain-identity.js";
import { errorBody, statusFor } from "./errors.js";
import { type InviteSettings, readInviteSettings } from "./invite-settings.js";
import { readSystemMailSettings, type SystemMailSettings } from "./system-mail-settings.js";
import { serveTestOutbox, TEST_OUTBOX_PATH } from "./test-outbox-app.js";
import { createTrackingApp } from "./tracking-app.js";
import { readTrackingSettings, type TrackingSettings } from "./tracking-settings.js";
import { createUnsubscribeApp } from "./unsubscribe-app.js";
import { errorPage } from "./unsubscribe-page.js";
import { readUnsubscribeSettings, type UnsubscribeSettings } from "./unsubscribe-settings.js";
import { readUsageSettings, type UsageSettings } from "./usage-settings.js";

// The marketing ceiling (D-131): the most marketing emails one person gets in a calendar month. It
// is optional. Without it there is no ceiling.
type MarketingCeilingSettings = { MARKETING_CEILING_PER_MONTH?: string | undefined };

// The setting `MAX_REQUEST_BYTES` is not in `wrangler.jsonc`. See the note there and D-035. The
// HYPERDRIVE binding is there (D-041), and the Worker still checks for it, so a bad setup gives a
// clear answer and not a crash.
type ApiEnv = Env &
  ApiSettings &
  AuthSettings &
  SystemMailSettings &
  InviteSettings &
  UnsubscribeSettings &
  TrackingSettings &
  UsageSettings &
  MarketingCeilingSettings &
  DomainIdentitySettings & {
    HYPERDRIVE?: { connectionString: string };
    // `test` mounts the read door of the test outbox (D-143). Only the exact text `test` does it.
    ENV?: string | undefined;
  };

function notSetUp(reason: string): Response {
  // The reason names a setting and shows no value. The caller gets no detail.
  console.error(JSON.stringify({ event: "api_not_set_up", reason }));
  return Response.json(
    errorBody({
      code: "server_misconfigured",
      message: "The server is not set up yet. Try again later.",
    }),
    { status: statusFor("server_misconfigured") },
  );
}

// The unsubscribe page (D-051). It has its own settings and its own "not set up" answer, in HTML
// because a person reads it. A bad setting for the API never stops an unsubscribe, and a bad setting
// here never stops the API.
async function unsubscribe(
  request: Request,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  const notSetUpPage = (reason: string): Response => {
    console.error(JSON.stringify({ event: "unsubscribe_not_set_up", reason }));
    return new Response(errorPage(), {
      status: 500,
      headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store" },
    });
  };
  let config: ReturnType<typeof readUnsubscribeSettings>;
  try {
    config = readUnsubscribeSettings(env);
  } catch (error) {
    return notSetUpPage(error instanceof Error ? error.message : "settings");
  }
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    return notSetUpPage("The HYPERDRIVE binding is not set.");
  }
  const { db, close } = createDb(connectionString);
  const app = createUnsubscribeApp({
    config,
    find: (messageId) => findUnsubscribeTarget(db, messageId),
    unsubscribe: (messageId) => unsubscribeByMessage(db, messageId),
  });
  try {
    return await app.fetch(request);
  } finally {
    ctx.waitUntil(close());
  }
}

// Saves one email of sign-in as system mail and puts it on the transactional queue (D-152). It goes
// through the same checks as any transactional send. A refusal (a suppressed address, a paused
// stream) is thrown as a plain error, and the sign-in library logs its kind and nothing else.
async function saveSystemMail(
  db: Db,
  env: ApiEnv,
  config: SystemMailConfig,
  input: { to: string; link: string },
  kind: "reset" | "check",
): Promise<void> {
  const words = kind === "reset" ? passwordResetMail(input.link) : emailCheckMail(input.link);
  const saved = await sendSystemMail(
    db,
    config,
    { to: input.to, subject: words.subject, text: words.text },
    { bodies: createR2BodyStore(env.BODIES) },
  );
  if (!saved.ok) throw new Error(`System mail was refused: ${saved.error.code}.`);
  await env.TRANSACTIONAL_QUEUE.send({ accountId: config.accountId, messageId: saved.messageId });
}

// Makes an invite and saves the email that carries its token (D-153). The token lives in this
// function only: it goes into the email and is never returned, logged or saved. A refusal before
// anything is saved ends the invite at once, so no open invite is left without an email.
async function inviteWithMail(
  db: Db,
  env: ApiEnv,
  caller: PersonCaller,
  input: InviteMemberInput,
): Promise<InviteDoorResult> {
  const notReady: InviteDoorResult = {
    ok: false,
    error: {
      code: "server_misconfigured",
      message: "Invites are not set up yet. Ask the team that runs this service.",
    },
  };
  const mail = readSystemMailSettings(env);
  const invites = readInviteSettings(env);
  if (!mail.ok || !invites.ok) {
    console.error(
      JSON.stringify({
        event: "invites_not_set_up",
        reason: !mail.ok ? mail.reason : !invites.ok ? invites.reason : "",
      }),
    );
    return notReady;
  }
  if (mail.config === null || invites.config === null) return notReady;

  const made = await inviteMemberAs(db, caller, input, { perDay: invites.config.perDay });
  if (!made.ok) return made;
  if (made.token === null) return { ok: true, invite: made.invite, duplicate: true };

  const link = new URL(invites.config.acceptUrl);
  link.searchParams.set("token", made.token);
  const words = teamInviteMail(link.toString());
  let saved: Awaited<ReturnType<typeof sendSystemMail>>;
  try {
    saved = await sendSystemMail(
      db,
      mail.config,
      { to: made.invite.email, subject: words.subject, text: words.text },
      { bodies: createR2BodyStore(env.BODIES) },
    );
  } catch (error) {
    await revokeInviteAs(db, caller, { inviteId: made.invite.id });
    throw error;
  }
  if (!saved.ok) {
    await revokeInviteAs(db, caller, { inviteId: made.invite.id });
    if (saved.error.code === "recipient_suppressed") {
      return {
        ok: false,
        error: {
          code: "recipient_suppressed",
          message: "We cannot send email to this address. Invite another address.",
          field: "email",
        },
      };
    }
    console.error(JSON.stringify({ event: "invite_mail_refused", code: saved.error.code }));
    return notReady;
  }
  try {
    await env.TRANSACTIONAL_QUEUE.send({
      accountId: mail.config.accountId,
      messageId: saved.messageId,
    });
  } catch {
    // The email is saved. The sweep job puts it on the queue later, so the invite stays.
    console.error(JSON.stringify({ event: "invite_queue_failed" }));
  }
  return { ok: true, invite: made.invite, duplicate: false };
}

// The sign-in routes (D-139). They have their own settings and their own "not set up" answer, so a
// bad sign-in setting never stops `/v1` for keys, and a bad `/v1` setting never stops a sign-in.
async function signIn(request: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
  const notSetUp = (reason: string): Response => {
    console.error(JSON.stringify({ event: "auth_not_set_up", reason }));
    return Response.json(
      errorBody({
        code: "server_misconfigured",
        message: "Sign-in is not set up yet. Try again later.",
      }),
      { status: statusFor("server_misconfigured"), headers: { "Cache-Control": "no-store" } },
    );
  };
  const settings = readAuthSettings(env);
  if (!settings.ok) return notSetUp(settings.reason);
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    return notSetUp("The HYPERDRIVE binding is not set.");
  }
  const mailSettings = readSystemMailSettings(env);
  if (!mailSettings.ok) return notSetUp(mailSettings.reason);
  if (settings.config.requireEmailCheck === true && mailSettings.config === null) {
    return notSetUp("The setting AUTH_REQUIRE_EMAIL_CHECK needs system mail, and none is set.");
  }
  const { db, close } = createDb(connectionString);
  const systemMail = mailSettings.config;
  // The work that runs after the answer uses the same connection, so it must end before the
  // connection closes.
  const afterAnswer: Promise<unknown>[] = [];
  const mail: AuthMail | undefined =
    systemMail === null
      ? undefined
      : {
          sendPasswordReset: (input) => saveSystemMail(db, env, systemMail, input, "reset"),
          sendEmailCheck: (input) => saveSystemMail(db, env, systemMail, input, "check"),
        };
  const auth = createAuth({
    db,
    config: settings.config,
    ...(mail === undefined ? {} : { mail }),
    // The mail is saved after the answer is sent, so an address that exists and one that does not
    // take the same time (D-152).
    runInBackground: (work) => {
      afterAnswer.push(work);
      ctx.waitUntil(work);
    },
  });
  const app = createAuthApp({
    handle: (incoming) => auth.handler(incoming),
    passwordReset: mail !== undefined,
    emailCheck: mail !== undefined && settings.config.requireEmailCheck === true,
  });
  try {
    return await app.fetch(request);
  } finally {
    ctx.waitUntil(Promise.allSettled(afterAnswer).then(() => close()));
  }
}

// The open and click routes (D-136). They have their own settings and their own "not set up"
// answer, so a bad setting here never stops the API, and a bad setting for the API never stops a
// click. With a bad setup, both an open and a click get a plain 500 and a log line that names the
// setting. The picture is hidden in the email (`display:none`), so nobody sees a broken image.
async function tracking(request: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
  const notSetUp = (reason: string): Response => {
    console.error(JSON.stringify({ event: "tracking_not_set_up", reason }));
    return new Response("This link does not work right now. Try again later.", {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=UTF-8", "Cache-Control": "no-store" },
    });
  };
  let config: ReturnType<typeof readUnsubscribeSettings>;
  let machine: ReturnType<typeof readTrackingSettings>;
  try {
    config = readUnsubscribeSettings(env);
    machine = readTrackingSettings(env);
  } catch (error) {
    return notSetUp(error instanceof Error ? error.message : "settings");
  }
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    return notSetUp("The HYPERDRIVE binding is not set.");
  }
  const { db, close } = createDb(connectionString);
  const app = createTrackingApp({
    config,
    now: () => new Date(),
    record: (input) => recordEngagement(db, { ...input, machine }),
  });
  try {
    return await app.fetch(request);
  } finally {
    ctx.waitUntil(close());
  }
}

// The most messages that one call of the queue takes (a Cloudflare Queues limit).
const QUEUE_BATCH_LIMIT = 100;
const UNSUBSCRIBE_PREFIX = "/unsubscribe";
const TRACKING_PREFIX = "/t/";
const AUTH_PREFIX = "/auth";

export default {
  async fetch(request: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === UNSUBSCRIBE_PREFIX || pathname.startsWith(`${UNSUBSCRIBE_PREFIX}/`)) {
      return unsubscribe(request, env, ctx);
    }
    if (pathname.startsWith(TRACKING_PREFIX)) return tracking(request, env, ctx);
    // The test outbox is read here, and only here, when ENV is exactly `test`. In any other
    // environment this path is not special: it falls through and is an unknown route (D-143).
    if (isTestEnvironment(env.ENV) && pathname.startsWith(TEST_OUTBOX_PATH)) {
      return serveTestOutbox(request, env.BODIES);
    }
    if (pathname === AUTH_PREFIX || pathname.startsWith(`${AUTH_PREFIX}/`)) {
      return signIn(request, env, ctx);
    }
    let maxRequestBytes: number;
    try {
      maxRequestBytes = readApiSettings(env).maxRequestBytes;
    } catch (error) {
      return notSetUp(error instanceof Error ? error.message : "settings");
    }
    const connectionString = env.HYPERDRIVE?.connectionString;
    if (typeof connectionString !== "string" || connectionString === "") {
      return notSetUp("The HYPERDRIVE binding is not set.");
    }

    // The connection opens on the first query, so an answer that needs no database costs none.
    const { db, close } = createDb(connectionString);
    const bodies = createR2BodyStore(env.BODIES);
    const identities = createDomainIdentityClient(env);
    const app = createApp({
      maxRequestBytes,
      authenticate: (secret) => authenticateApiKey(db, secret),
      // The cookie of a sign-in. The sign-in settings are read only for a call that needs them, so
      // a key call never depends on them (D-139).
      authenticatePerson: async (incoming) => {
        const settings = readAuthSettings(env);
        if (!settings.ok) {
          console.error(JSON.stringify({ event: "auth_not_set_up", reason: settings.reason }));
          return {
            ok: false,
            error: {
              code: "server_misconfigured",
              message: "Sign-in is not set up yet. Try again later.",
            },
          };
        }
        // This call only reads the sign-in cookie. It sends no email, so it needs no mail, and the
        // email check (D-152) must not stop it.
        const { requireEmailCheck: _unused, ...config } = settings.config;
        const auth = createAuth({ db, config });
        const found = await personFromRequest(auth, db, incoming, settings.config.trustedOrigins);
        if (found.ok) return found;
        if (found.reason === "account_not_found") {
          return {
            ok: false,
            error: {
              code: "not_found",
              message: "There is no account with this ID that you belong to.",
              field: "X-Account-Id",
            },
          };
        }
        return found.reason === "invalid_origin"
          ? {
              ok: false,
              error: {
                code: "invalid_origin",
                message: "This call must come from the dashboard.",
              },
            }
          : {
              ok: false,
              error: {
                code: "not_signed_in",
                message: "Sign in to do this. Agents use an API key instead.",
              },
            };
      },
      inviteMember: (caller, input) => inviteWithMail(db, env, caller, input),
      listInvites: (caller, input) => listInvitesAs(db, caller, input),
      revokeInvite: (caller, input) => revokeInviteAs(db, caller, input),
      acceptInvite: (caller, input) => acceptInviteAs(db, caller, input),
      listMyAccounts: (userId) => listMyAccounts(db, userId),
      send: (caller, input) => sendTransactionalAs(db, caller, input, { bodies }),
      upsertContact: (caller, input) => upsertContactAs(db, caller, input),
      changeContactDetails: (caller, input) => changeContactDetailsAs(db, caller, input),
      createSegment: (caller, input) => createSegmentAs(db, caller, input),
      listSegments: (caller, input) => listSegmentsAs(db, caller, input),
      getSegment: (caller, input) => getSegmentAs(db, caller, input),
      updateSegment: (caller, input) => updateSegmentAs(db, caller, input),
      countSegment: (caller, input) => countSegmentAs(db, caller, input),
      createTemplate: (caller, input) => createTemplateAs(db, caller, input),
      listTemplates: (caller, input) => listTemplatesAs(db, caller, input),
      getTemplate: (caller, input) => getTemplateAs(db, caller, input),
      previewTemplate: (caller, input) => previewTemplateAs(db, caller, input),
      updateTemplate: (caller, input) => updateTemplateAs(db, caller, input),
      blockAddress: (caller, input) => blockAddressAs(db, caller, input),
      unsubscribeContact: (caller, input) => unsubscribeContactAs(db, caller, input),
      blockAddresses: (caller, input) => blockAddressesAs(db, caller, input),
      unsubscribeContacts: (caller, input) => unsubscribeContactsAs(db, caller, input),
      importContacts: (caller, input) => importContactsAs(db, caller, input),
      deleteContact: (caller, input) => deleteContactAs(db, caller, input),
      mergeContacts: (caller, input) => mergeContactsAs(db, caller, input),
      getUsage: async (caller, input) => {
        // The scope is checked first, so a bad setting never shows to a key that may not ask.
        if (!caller.scopes.includes("usage:read"))
          return getUsageAs(db, caller, { ...input, limit: null });
        // Only the read of the setting is in the try. A fault in the database is not a mistake in
        // the settings, and it must not be called one.
        let limit: number | null;
        try {
          limit = readUsageSettings(env).activeContactsLimit;
        } catch (error) {
          console.error(
            JSON.stringify({ event: "api_not_set_up", reason: "ACTIVE_CONTACTS_LIMIT" }),
          );
          return {
            ok: false,
            error: {
              code: "server_misconfigured",
              message:
                error instanceof Error
                  ? error.message
                  : "The setting ACTIVE_CONTACTS_LIMIT is bad.",
            },
          };
        }
        return getUsageAs(db, caller, { ...input, limit });
      },
      getAccount: (caller) => getAccountAs(db, caller),
      getSending: (caller) => getSendingAs(db, caller),
      getLimits: async (caller) => {
        // As for usage: the scope first, and only the read of the setting in the try.
        if (!caller.scopes.includes("account:read")) {
          return getLimitsAs(db, caller, { activeContactsLimit: null });
        }
        let activeContactsLimit: number | null;
        try {
          activeContactsLimit = readUsageSettings(env).activeContactsLimit;
        } catch (error) {
          console.error(
            JSON.stringify({ event: "api_not_set_up", reason: "ACTIVE_CONTACTS_LIMIT" }),
          );
          return {
            ok: false,
            error: {
              code: "server_misconfigured",
              message:
                error instanceof Error
                  ? error.message
                  : "The setting ACTIVE_CONTACTS_LIMIT is bad.",
            },
          };
        }
        return getLimitsAs(db, caller, { activeContactsLimit });
      },
      sendBroadcast: async (caller, input) => {
        // The scope is checked first, so a bad setting never shows to a key that may not send.
        if (!caller.scopes.includes("broadcasts:send")) return sendBroadcastAs(db, caller, input);
        // Only the read of the setting is in the try. It is read before the approval is used, so a
        // bad setting stops the send and the approval stays free.
        let marketingCeiling: number | null;
        try {
          marketingCeiling = readMarketingCeiling(env.MARKETING_CEILING_PER_MONTH);
        } catch (error) {
          console.error(
            JSON.stringify({ event: "api_not_set_up", reason: "MARKETING_CEILING_PER_MONTH" }),
          );
          return {
            ok: false,
            error: {
              code: "server_misconfigured",
              message:
                error instanceof Error
                  ? error.message
                  : "The setting MARKETING_CEILING_PER_MONTH is bad.",
            },
          };
        }
        return sendBroadcastAs(db, caller, { ...input, marketingCeiling });
      },
      scheduleBroadcast: (caller, input) => scheduleBroadcastAs(db, caller, input),
      enqueueMarketing: async (jobs) => {
        // The queue takes at most 100 messages in one call.
        for (let start = 0; start < jobs.length; start += QUEUE_BATCH_LIMIT) {
          await env.MARKETING_QUEUE.sendBatch(
            jobs.slice(start, start + QUEUE_BATCH_LIMIT).map((body) => ({ body })),
          );
        }
      },
      createList: (caller, input) => createListAs(db, caller, input),
      listLists: (caller, input) => listListsAs(db, caller, input),
      getList: (caller, input) => getListAs(db, caller, input),
      renameList: (caller, input) => renameListAs(db, caller, input),
      deleteList: (caller, input) => deleteListAs(db, caller, input),
      deleteTemplate: (caller, input) => deleteTemplateAs(db, caller, input),
      deleteSegment: (caller, input) => deleteSegmentAs(db, caller, input),
      addListContacts: (caller, input) => addListContactsAs(db, caller, input),
      removeListContact: (caller, input) => removeListContactAs(db, caller, input),
      listListContacts: (caller, input) => listListContactsAs(db, caller, input),
      get: (caller, input) => getMessageAs(db, caller, input),
      list: (caller, input) => listMessagesAs(db, caller, input),
      listContacts: (caller, input) => listContactsAs(db, caller, input),
      getContact: (caller, input) => getContactAs(db, caller, input),
      searchEvents: (caller, input) => searchEventsAs(db, caller, input),
      listDomains: (caller, input) => listDomainsAs(db, caller, input),
      getDomain: (caller, input) => getDomainAs(db, caller, input),
      createBroadcast: (caller, input) => createBroadcastDraftAs(db, caller, input),
      listBroadcasts: (caller, input) => listBroadcastsAs(db, caller, input),
      getBroadcast: (caller, input) => getBroadcastAs(db, caller, input),
      getBroadcastResults: (caller, input) => getBroadcastResultsAs(db, caller, input),
      updateBroadcast: (caller, input) => updateBroadcastDraftAs(db, caller, input),
      discardBroadcast: (caller, input) => discardBroadcastAs(db, caller, input),
      pullBackSendTime: (caller, input) => pullBackSendTimeAs(db, caller, input),
      cancelBroadcast: (caller, input) => cancelBroadcastAs(db, caller, input),
      duplicateBroadcast: (caller, input) => duplicateBroadcastAs(db, caller, input),
      previewBroadcast: (caller, input) => previewBroadcastAs(db, caller, input),
      listContactLists: (caller, input) => listContactListsAs(db, caller, input),
      requestBroadcastSend: (caller, input) => requestBroadcastSendAs(db, caller, input),
      createKey: (caller, input) => createKeyAs(db, caller, input),
      revokeKey: (caller, input) => revokeKeyAs(db, caller, input),
      pauseKey: (caller, input) => pauseKeyAs(db, caller, input),
      rotateKey: (caller, input) => rotateKeyAs(db, caller, input),
      changeKey: (caller, input) => changeKeyAs(db, caller, input),
      addDomain: (caller, input) => addDomainAs(db, caller, input, identities),
      verifyDomain: (caller, input) => verifyDomainAs(db, caller, input, identities),
      removeDomain: (caller, input) => removeDomainAs(db, caller, input, identities),
      getDomainRecords: (caller, input) => getDomainRecordsAs(db, caller, input),
      getStats: (caller, input) => getStatsAs(db, caller, input),
      listSuppressions: (caller, input) => listSuppressionsAs(db, caller, input),
      getStreams: (caller) => getStreamsAs(db, caller),
      listSenders: (caller, input) => listSendersAs(db, caller, input),
      readActivity: (caller, input) => readActivityAs(db, caller, input),
      listKeys: (caller, input) => listKeysAs(db, caller, input),
      listApprovals: (caller, input) => listApprovalsAs(db, caller, input),
      getApproval: (caller, input) => getApprovalAs(db, caller, input),
      // A person who signed in takes back a request that they asked for. A key takes back its own
      // (D-155).
      withdrawApproval: (caller, input) =>
        caller.actorType === "person"
          ? withdrawOwnApprovalAsPerson(db, caller, input)
          : withdrawApprovalAs(db, caller, input),
      approveApproval: (caller, input) => approveApprovalAs(db, caller, input),
      rejectApproval: (caller, input) => rejectApprovalAs(db, caller, input),
      liftPause: (caller, input) => liftPauseAs(db, caller, input),
      listTeamMembers: (caller, input) => listTeamMembersAs(db, caller, input),
      changeMemberRole: (caller, input) => changeMemberRoleAs(db, caller, input),
      removeMember: (caller, input) => removeMemberAs(db, caller, input),
      listConsents: (caller, input) => listConsentsAs(db, caller, input),
      listPauses: (caller, input) => listPausesAs(db, caller, input),
      getSender: (caller, input) => getSenderAs(db, caller, input),
      createSender: (caller, input) => createSenderAs(db, caller, input),
      renameSender: (caller, input) => renameSenderAs(db, caller, input),
      deleteSender: (caller, input) => deleteSenderAs(db, caller, input),
      getSuppression: (caller, input) => getSuppressionAs(db, caller, input),
      getKey: (caller, input) => getKeyAs(db, caller, input),
      getActivityEntry: (caller, input) => getActivityEntryAs(db, caller, input),
      getEvent: (caller, input) => getEventAs(db, caller, input),
      getPause: (caller, input) => getPauseAs(db, caller, input),
      enqueue: async (job) => {
        await env.TRANSACTIONAL_QUEUE.send(job);
      },
    });
    try {
      return await app.fetch(request);
    } finally {
      ctx.waitUntil(close());
    }
  },
};
