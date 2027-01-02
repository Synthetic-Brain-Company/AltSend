import {
  alertStreamPauses,
  checkAutoPause,
  cleanSignIn,
  createR2BodyEraser,
  createR2BodyStore,
  deleteOldBodies,
  deleteOldBroadcastWords,
  deliverMarketingMessage,
  deliverMessage,
  expireApprovals,
  failStuckClaims,
  findActiveStreams,
  findStaleQueuedMessages,
  markMessagesQueued,
  readMarketingCeiling,
  readSoftBounceRule,
  recheckPendingDomains,
  recordEmailEventByMessageId,
  releaseDueBroadcasts,
} from "@altsend/core";
import { createDb } from "@altsend/db";
import { addTracking, buildUnsubscribeLink, getEmailIdentity, identityState } from "@altsend/email";
import { AUTO_PAUSE_RULES, reportAutoPause, runAutoPause } from "./auto-pause.js";
import {
  type MarketingSettings,
  readMarketingConfig,
  readTrackingEnabled,
} from "./marketing-settings.js";
import {
  type PipelineSettings,
  readApprovalExpiryConfig,
  readAutoPauseJobConfig,
  readBodyCleanupConfig,
  readDeliverConfig,
  readDomainCheckConfig,
  readPauseAlertConfig,
  readScheduledSendConfig,
  readSesBlockErrorTypes,
  readSesConfig,
  readSignInCleanupConfig,
  readSweepConfig,
  readWordsCleanupConfig,
} from "./pipeline-settings.js";
import { handleBatch } from "./queue-handler.js";
import { SEND_LIMITER_NAME } from "./send-limiter.js";
import { senderFor } from "./sender.js";
import { handleEventBatch } from "./ses-events-handler.js";
import { runSweep } from "./sweep.js";

export { SendLimiter } from "./send-limiter.js";

// `HYPERDRIVE` is in `wrangler.jsonc` (D-041). Its ID is a placeholder until Mridu makes the
// Hyperdrive config in Cloudflare. The Worker still checks for the binding (D-032).
// `SES_EVENTS_QUEUE_NAME` comes from `vars` in `wrangler.jsonc`. It is typed as plain text here,
// because the Worker must also work when it is missing or empty (it then means "no SES queue").
// `SES_EVENTS_DEAD_LETTER_QUEUE_NAME` is the same, for the queue that holds news that failed
// (D-057).
type PipelineEnv = Omit<
  Env,
  "SES_EVENTS_QUEUE_NAME" | "SES_EVENTS_DEAD_LETTER_QUEUE_NAME" | "MARKETING_QUEUE_NAME"
> &
  PipelineSettings &
  MarketingSettings & {
    HYPERDRIVE?: { connectionString: string };
    // The name of the marketing queue (D-106). Missing or empty means "no marketing queue".
    MARKETING_QUEUE_NAME?: string | undefined;
    SES_EVENTS_QUEUE_NAME?: string | undefined;
    SES_EVENTS_DEAD_LETTER_QUEUE_NAME?: string | undefined;
  };

// Saves the news that the edge Worker queued. It needs only the database, so a missing SES
// setting cannot hold back a bounce or a complaint. News that failed before comes back here from
// the dead-letter queue (D-057). It is saved the same way, and the log line says so.
async function saveSesEvents(
  batch: MessageBatch<unknown>,
  env: PipelineEnv,
  deadLetter: boolean,
): Promise<void> {
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  // The soft-bounce rule is read here and never throws: a bad setting must not hold back a hard
  // bounce or a complaint in the same batch. A bad value turns the rule off and is counted.
  let softBounceRule: ReturnType<typeof readSoftBounceRule> = null;
  let softBounceSettingInvalid = false;
  try {
    softBounceRule = readSoftBounceRule(env.SOFT_BOUNCE_LIMIT, env.SOFT_BOUNCE_WINDOW_DAYS);
  } catch {
    softBounceSettingInvalid = true;
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await handleEventBatch(batch.messages, {
      record: (job) => recordEmailEventByMessageId(db, job, softBounceRule),
    });
    // Counts only. Nothing here names a message, an account or an address.
    console.log(
      JSON.stringify({
        event: "ses_events_batch",
        ...summary,
        ...(deadLetter ? { deadLetter: true } : {}),
        ...(softBounceSettingInvalid ? { softBounceSettingInvalid: true } : {}),
      }),
    );
  } finally {
    await close();
  }
}

// Delivers one batch of marketing emails (D-106). The settings come first, the same as for the
// transactional queue: a missing or bad one throws before the database is opened or a message is
// claimed, so the queue tries the whole batch again later and nothing is lost. The marketing
// settings are read here only, so a missing unsubscribe secret never stops the transactional queue.
async function deliverMarketingBatch(
  batch: MessageBatch<unknown>,
  env: PipelineEnv,
): Promise<void> {
  const send = senderFor(env);
  const config = { ...readDeliverConfig(env), sesBlockErrorTypes: readSesBlockErrorTypes(env) };
  const unsubscribe = await readMarketingConfig(env);
  const trackingEnabled = readTrackingEnabled(env);
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const limiter = env.SEND_LIMITER.getByName(SEND_LIMITER_NAME);
    const summary = await handleBatch(batch.messages, {
      deliver: (job) =>
        deliverMarketingMessage(
          db,
          {
            now: () => new Date(),
            // The account goes with the slot, for the cap of an account (D-147).
            takeSlot: (stream) => limiter.trySlot(stream, job.accountId),
            send,
            unsubscribeUrl: (messageId) => buildUnsubscribeLink(unsubscribe, messageId),
            trackHtml: trackingEnabled
              ? (messageId, html) => addTracking(unsubscribe, messageId, html)
              : undefined,
          },
          config,
          job,
        ),
      requeue: async (job, delaySeconds) => {
        await env.MARKETING_QUEUE.send(job, { delaySeconds });
        // Tell the sweep a job is on its way, so it does not add another (D-036).
        await markMessagesQueued(db, [job], new Date());
      },
    });
    // Counts only. Nothing here names a message, an account or an address.
    console.log(JSON.stringify({ event: "marketing_queue_batch", ...summary }));
  } finally {
    await close();
  }
}

// Checks each stream that had news lately, and pauses the ones that went bad (D-049). A bad
// setting throws before the database is opened. A stream that cannot be checked is logged and
// does not stop the others, and the run fails after all of them were tried.
async function runAutoPauseJob(env: PipelineEnv): Promise<void> {
  const config = readAutoPauseJobConfig(env);
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await runAutoPause(
      {
        now: () => new Date(),
        find: (input) => findActiveStreams(db, input),
        check: (input) => checkAutoPause(db, AUTO_PAUSE_RULES, input),
      },
      config,
    );
    reportAutoPause(summary);
  } finally {
    await close();
  }
}

// Fails each claim that nobody finished, and puts a job back for each saved message that no job
// has reached for a while (D-036). Marketing mail is swept too (D-106), each stream on its own
// queue. Each stream runs even if the other fails, and a failure is thrown at the end, so the run
// fails in plain sight. A bad setting throws before the database is opened.
async function runSweepJob(env: PipelineEnv): Promise<void> {
  const config = readSweepConfig(env);
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    // The order does not change the work: each stream has its own queue, and a failure in one
    // never skips the other. Transactional is last, so its line is still the last one logged.
    const streams = [
      { stream: "marketing", queue: env.MARKETING_QUEUE, event: "marketing_sweep" },
      { stream: "transactional", queue: env.TRANSACTIONAL_QUEUE, event: "sweep" },
    ] as const;
    const failures: unknown[] = [];
    for (const { stream, queue, event } of streams) {
      try {
        const summary = await runSweep(
          {
            now: () => new Date(),
            failStuck: (input) => failStuckClaims(db, { ...input, stream }),
            find: (input) => findStaleQueuedMessages(db, { ...input, stream }),
            enqueue: async (jobs) => {
              await queue.sendBatch(jobs.map((job) => ({ body: job })));
            },
            mark: (jobs, at) => markMessagesQueued(db, jobs, at),
          },
          config,
        );
        // Counts only. Nothing here names a message, an account or an address.
        console.log(JSON.stringify({ event, ...summary }));
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new Error("The sweep failed for both streams.");
  } finally {
    await close();
  }
}

// Deletes the saved body of each email that ended and is old enough (D-109). It does nothing, and
// does not open the database, until `BODY_RETENTION_DAYS` is set. A body that could not be deleted
// is counted, logged as a count, and the run fails after all of them were tried, so the next run
// tries again and the failure is in plain sight.
async function runBodyCleanupJob(env: PipelineEnv): Promise<void> {
  const config = readBodyCleanupConfig(env);
  if (config === null) return;
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await deleteOldBodies(
      db,
      { now: () => new Date(), bodies: createR2BodyEraser(env.BODIES) },
      config,
    );
    // Counts only. Nothing here names a message, an account or an address.
    console.log(JSON.stringify({ event: "body_cleanup", ...summary }));
    if (summary.failed > 0) throw new Error("Some bodies could not be deleted. See the logs.");
  } finally {
    await close();
  }
}

// Ends the approval requests that waited too long (D-114). It is off, and does not open the
// database, until `APPROVAL_TTL_HOURS` is set. The log line holds a count only.
async function runApprovalExpiryJob(env: PipelineEnv): Promise<void> {
  const config = readApprovalExpiryConfig(env);
  if (config === null) return;
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await expireApprovals(db, { now: new Date(), ttlMs: config.ttlMs });
    console.log(JSON.stringify({ event: "approval_expiry", ...summary }));
  } finally {
    await close();
  }
}

// Asks SES about each domain that is still pending and saves the answer (D-122). It is off, and
// does not open the database, until `DOMAIN_CHECK_MAX_AGE_HOURS` is set. It only reads from SES.
// The log line holds counts only: no domain, no account.
async function runDomainCheckJob(env: PipelineEnv): Promise<void> {
  const config = readDomainCheckConfig(env);
  if (config === null) return;
  const sesConfig = readSesConfig(env);
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await recheckPendingDomains(
      db,
      {
        // Only `get`. This job never makes or removes a domain in SES.
        async get(domain) {
          const result = await getEmailIdentity(sesConfig, domain);
          if (result.ok) {
            return {
              ok: true,
              identity: {
                state: identityState(result.identity),
                dkimTokens: result.identity.dkimTokens,
              },
            };
          }
          return {
            ok: false,
            reason: result.error.code === "ses_not_found" ? "not_found" : "unavailable",
          };
        },
      },
      { now: new Date(), ...config },
    );
    console.log(JSON.stringify({ event: "domain_check", ...summary }));
  } finally {
    await close();
  }
}

// The jobs of the timer that were here first. A new job is added after them, so they keep their place.
const EARLIER_JOBS = [runAutoPauseJob, runSweepJob, runBodyCleanupJob, runApprovalExpiryJob];

export default {
  // Runs the queues. The SES news queue and its dead-letter queue are saved by `saveSesEvents`
  // (D-037, D-057). The marketing queue is delivered by `deliverMarketingBatch` (D-106). Every
  // other batch is the transactional queue (D-030, D-032): one batch of jobs, one at a time.
  async queue(batch: MessageBatch<unknown>, env: PipelineEnv): Promise<void> {
    // A setting that is missing or empty never matches, so a batch with no name is not news.
    const isNamed = (name: string | undefined) =>
      typeof name === "string" && name !== "" && batch.queue === name;
    if (isNamed(env.SES_EVENTS_QUEUE_NAME)) return saveSesEvents(batch, env, false);
    if (isNamed(env.SES_EVENTS_DEAD_LETTER_QUEUE_NAME)) return saveSesEvents(batch, env, true);
    if (isNamed(env.MARKETING_QUEUE_NAME)) return deliverMarketingBatch(batch, env);

    // Settings first. A missing or bad one throws before the database is opened or a message is
    // claimed, so the queue tries the whole batch again later and nothing is lost.
    const send = senderFor(env);
    const config = { ...readDeliverConfig(env), sesBlockErrorTypes: readSesBlockErrorTypes(env) };
    const connectionString = env.HYPERDRIVE?.connectionString;
    if (typeof connectionString !== "string" || connectionString === "") {
      throw new Error(
        "The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.",
      );
    }

    // Hyperdrive query caching must stay off for this config (CLAUDE.md, Gotchas).
    const { db, close } = createDb(connectionString);
    try {
      const bodies = createR2BodyStore(env.BODIES);
      const limiter = env.SEND_LIMITER.getByName(SEND_LIMITER_NAME);
      const summary = await handleBatch(batch.messages, {
        deliver: (job) =>
          deliverMessage(
            db,
            {
              now: () => new Date(),
              loadBody: (ref) => bodies.get(ref),
              takeSlot: (stream) => limiter.trySlot(stream),
              send,
            },
            config,
            job,
          ),
        requeue: async (job, delaySeconds) => {
          await env.TRANSACTIONAL_QUEUE.send(job, { delaySeconds });
          // Tell the sweep a job is on its way, so it does not add another (D-036).
          await markMessagesQueued(db, [job], new Date());
        },
      });
      // Counts only. Nothing here names a message, an account or an address.
      console.log(JSON.stringify({ event: "queue_batch", ...summary }));
    } finally {
      await close();
    }
  },

  // Runs on a schedule. It does three jobs, one after the other: the auto-pause check (D-049), the
  // sweep (D-036) and the body cleanup (D-109). Each runs even if another fails, because a bad
  // setting for one must not stop the others. Auto-pause goes first, because it protects the mail
  // of every account. The cleanup goes last: it is never urgent, and it logs after the sweep, so
  // the sweep line stays where it was. A failure is thrown at the end, so the run fails in plain
  // sight and the next one tries again. The sign-in clean-up of D-154 runs after all of these, in its
  // own list (see HOUSEKEEPING_JOBS).
  async scheduled(_controller: ScheduledController, env: PipelineEnv): Promise<void> {
    const failures: unknown[] = [];
    for (const job of [...EARLIER_JOBS, runDomainCheckJob]) {
      try {
        await job(env);
      } catch (error) {
        failures.push(error);
      }
    }
    // These run last. They are not urgent, and they log after every job above.
    for (const job of LATER_JOBS) {
      try {
        await job(env);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const job of LAST_JOBS) {
      try {
        await job(env);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const job of HOUSEKEEPING_JOBS) {
      try {
        await job(env);
      } catch (error) {
        failures.push(error);
      }
    }
    // One failure is thrown as it is. Two are joined, so neither is lost.
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new Error(
        `${failures.length === 2 ? "Both" : "All"} scheduled jobs failed. ${failures
          .map((error) => (error instanceof Error ? error.message : "Unknown error."))
          .join(" ")}`,
      );
    }
  },
};

// Tells the owners and the admins of an account that a stream was paused (D-148). It is off, and
// does not open the database, until `PAUSE_ALERT_FROM` is set. It runs last of all, in its own
// loop. A pause that the auto-pause job makes is told in the same run or the next one. The email goes
// through the same limiter as every SES call, as a transactional send. The log line holds counts
// only: no account, no name, no address.
async function runPauseAlertJob(env: PipelineEnv): Promise<void> {
  const config = readPauseAlertConfig(env);
  if (config === null) return;
  // Read before the database is opened, so a missing SES setting stops the run and nothing is
  // claimed.
  const send = senderFor(env);
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const limiter = env.SEND_LIMITER.getByName(SEND_LIMITER_NAME);
    const summary = await alertStreamPauses(
      db,
      { now: () => new Date(), takeSlot: () => limiter.trySlot("transactional"), send },
      config,
    );
    console.log(JSON.stringify({ event: "pause_alert", ...summary }));
    if (summary.failed > 0) {
      throw new Error(
        "Some pause alert emails could not be sent. Check the SES settings and PAUSE_ALERT_FROM.",
      );
    }
  } finally {
    await close();
  }
}

// Starts the sends that a person approved for a time that has now come (D-127). It is off, and
// does not open the database, until `SCHEDULED_SEND_MAX_LATE_HOURS` is set. The emails are saved
// first, in core, then put on the marketing line here. If the line fails, the emails stay saved
// and the sweep puts them on it later. The log line holds counts only: no name, no account.
async function runScheduledSendJob(env: PipelineEnv): Promise<void> {
  const config = readScheduledSendConfig(env);
  if (config === null) return;
  // Read before the database is opened, so a bad value stops the run and nothing is started.
  const marketingCeiling = readMarketingCeiling(env.MARKETING_CEILING_PER_MONTH);
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await releaseDueBroadcasts(db, {
      now: new Date(),
      maxLateMs: config.maxLateMs,
      limit: config.batchSize,
      marketingCeiling,
    });
    let queueFailed = false;
    // The line takes at most 100 jobs in one call.
    for (let start = 0; start < summary.jobs.length; start += 100) {
      const jobs = summary.jobs.slice(start, start + 100);
      try {
        await env.MARKETING_QUEUE.sendBatch(jobs.map((job) => ({ body: job })));
        await markMessagesQueued(db, jobs, new Date());
      } catch {
        queueFailed = true;
      }
    }
    console.log(
      JSON.stringify({
        event: "scheduled_send",
        started: summary.started,
        skippedByCeiling: summary.skippedByCeiling,
        lapsed: summary.lapsed,
        waiting: summary.waiting,
        emails: summary.jobs.length,
        queueFailed,
      }),
    );
    if (queueFailed) {
      throw new Error("Some scheduled emails could not be put on the line. The sweep will retry.");
    }
  } finally {
    await close();
  }
}

// Wipes the words of marketing sends that ended and are older than the retention time (D-128). It
// is off, and does not open the database, until `MARKETING_WORDS_RETENTION_DAYS` is set. Core
// decides what may go: a send that ended, with no email still waiting. The log line holds counts
// only. Nothing here names an account or holds a word of a text.
async function runWordsCleanupJob(env: PipelineEnv): Promise<void> {
  const config = readWordsCleanupConfig(env);
  if (config === null) return;
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await deleteOldBroadcastWords(db, { now: () => new Date() }, config);
    console.log(JSON.stringify({ event: "words_cleanup", ...summary }));
  } finally {
    await close();
  }
}

// Deletes old sign-in rows: sessions, rate limit counts, links and invites that ended (D-154). It
// is off, and does not open the database, until `SIGN_IN_RETENTION_DAYS` is set. Core decides what
// may go: only a row that ended, and ended longer ago than the retention time. The log line holds
// counts only: no network address, no email address, no token.
async function runSignInCleanupJob(env: PipelineEnv): Promise<void> {
  const config = readSignInCleanupConfig(env);
  if (config === null) return;
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (typeof connectionString !== "string" || connectionString === "") {
    throw new Error("The HYPERDRIVE binding is not set. Add it in the Worker settings and retry.");
  }
  const { db, close } = createDb(connectionString);
  try {
    const summary = await cleanSignIn(db, { now: () => new Date() }, config);
    console.log(JSON.stringify({ event: "sign_in_cleanup", ...summary }));
  } finally {
    await close();
  }
}

// The jobs that the timer runs after the domain check, in this order. A new job goes at the end.
const LATER_JOBS = [runScheduledSendJob, runWordsCleanupJob];

// The job that tells people about a pause (D-148). It has its own list and its own loop, after all
// the others, so the lists above keep the exact place that the older tests pin. A failure of any
// job before it does not stop it, and its failure does not stop them.
const LAST_JOBS = [runPauseAlertJob];

// The housekeeping (D-154). It has its own list and its own loop, after every other job, for the
// same reason: the lists above keep their exact place. It is never urgent, so a failure of any
// job before it does not stop it, and its failure does not stop them.
const HOUSEKEEPING_JOBS = [runSignInCleanupJob];
