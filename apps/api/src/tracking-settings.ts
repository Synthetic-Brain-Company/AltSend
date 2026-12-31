import { type MachineActivityConfig, readMachineActivityConfig } from "@altsend/core";

// The settings that only the open and click routes read (D-136). They are separate from the rest
// of the API, so a bad value here never stops `/v1`, and a bad value there never stops a click.
// The secret for the links is the unsubscribe secret (`UnsubscribeSettings`).
//
// Both are optional. An error names the setting and never shows a value.
export type TrackingSettings = {
  // A request this many seconds after the send, or sooner, is marked as a likely program
  // (default 10). 0 turns this check off.
  TRACKING_MACHINE_MIN_SECONDS?: string | undefined;
  // Parts of network names that mark a mail privacy proxy, separated by commas (default `apple`).
  TRACKING_MACHINE_NETWORKS?: string | undefined;
};

export function readTrackingSettings(settings: TrackingSettings): MachineActivityConfig {
  return readMachineActivityConfig({
    minSeconds: settings.TRACKING_MACHINE_MIN_SECONDS,
    networks: settings.TRACKING_MACHINE_NETWORKS,
  });
}
