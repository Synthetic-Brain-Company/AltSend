import type { ActiveStream, CheckAutoPauseConfig, CheckAutoPauseResult } from "@altsend/core";
import { DEFAULT_AUTO_PAUSE_RATES, DEFAULT_AUTO_PAUSE_SAMPLES } from "@altsend/safeguards";
import type { AutoPauseJobConfig } from "./pipeline-settings.js";

// One run of the auto-pause job (D-049). It looks at each stream that had new mail or a new hard
// bounce or complaint lately, and asks `checkAutoPause` if the stream must pause. No runtime
// imports are needed, so the tests need no database and no clock.

// The rules. The two rates are fixed by `CLAUDE.md` (hard rule 4). The sample sizes come from
// Mridu (D-018). Both live in `packages/safeguards`, and nothing here changes them. They are not
// Worker settings on purpose: a setting could loosen the rates without a decision.
export const AUTO_PAUSE_RULES: CheckAutoPauseConfig = {
  ...DEFAULT_AUTO_PAUSE_RATES,
  ...DEFAULT_AUTO_PAUSE_SAMPLES,
};

export type AutoPauseDeps = {
  now: () => Date;
  // The streams with news since `since`.
  find: (input: { since: Date }) => Promise<ActiveStream[]>;
  // Judges one stream, and pauses it when the rules say so.
  check: (input: ActiveStream & { now: Date }) => Promise<Pick<CheckAutoPauseResult, "pause">>;
};

export type AutoPauseFailure = ActiveStream & {
  // The name of the error, such as `PostgresError`. Never its text, which can hold data.
  error: string;
};

export type AutoPauseSummary = {
  // Streams that were checked without an error.
  checked: number;
  // Streams that this run paused.
  newlyPaused: number;
  // Streams that were already paused and still must be.
  alreadyPaused: number;
  // Streams that could not be checked. The run goes on to the next stream.
  failures: AutoPauseFailure[];
};

// One stream that cannot be checked must not stop the others, so each check has its own try. The
// caller gets the failures and decides what to do. Each stream is judged on its own, and only
// that stream can pause. A stream that is already paused is checked again, which is safe.
// An error from `find` stops the run, because there is nothing to go on without it.
export async function runAutoPause(
  deps: AutoPauseDeps,
  config: AutoPauseJobConfig,
): Promise<AutoPauseSummary> {
  const at = deps.now();
  const streams = await deps.find({ since: new Date(at.getTime() - config.lookbackMs) });

  const summary: AutoPauseSummary = {
    checked: 0,
    newlyPaused: 0,
    alreadyPaused: 0,
    failures: [],
  };
  for (const { accountId, stream } of streams) {
    try {
      const result = await deps.check({ accountId, stream, now: at });
      summary.checked += 1;
      if (result.pause?.alreadyPaused === false) summary.newlyPaused += 1;
      if (result.pause?.alreadyPaused === true) summary.alreadyPaused += 1;
    } catch (error) {
      summary.failures.push({
        accountId,
        stream,
        error: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
  return summary;
}

// Writes what a run did, and fails the run when a stream could not be checked, so the failure is
// seen. The counts line has numbers only. A failed stream gets its own line with its IDs, which are
// not personal data, so a person can find it. The error text is left out, because it can hold
// data. The run fails only after every stream was tried (see `runAutoPause`).
export function reportAutoPause(summary: AutoPauseSummary): void {
  console.log(
    JSON.stringify({
      event: "auto_pause",
      checked: summary.checked,
      newlyPaused: summary.newlyPaused,
      alreadyPaused: summary.alreadyPaused,
      failed: summary.failures.length,
    }),
  );
  for (const failure of summary.failures) {
    console.log(JSON.stringify({ event: "auto_pause_failed", ...failure }));
  }
  if (summary.failures.length > 0) {
    throw new Error(
      `The auto-pause check failed for ${summary.failures.length} of ${summary.checked + summary.failures.length} streams. See the log lines named auto_pause_failed.`,
    );
  }
}
