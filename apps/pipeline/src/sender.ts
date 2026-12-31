import {
  isTestEnvironment,
  type OutboxBucket,
  type SendRawEmailInput,
  type SendRawEmailResult,
  sendRawEmail,
  storeInTestOutbox,
} from "@altsend/email";
import { type PipelineSettings, readSesConfig } from "./pipeline-settings.js";

// Who sends the raw email: SES, or the test outbox (D-143). The queue Worker asks here, in the
// same place where it read the SES settings before, so a missing or bad SES setting still throws
// before a message is claimed.
//
// The test outbox is used only when `ENV` is exactly `test`. Then no SES setting is needed and
// nothing leaves our account. Any other value, or none, reads the SES settings and sends through
// SES as before. The one check is `isTestEnvironment`.
export type SendRaw = (input: SendRawEmailInput) => Promise<SendRawEmailResult>;

export function senderFor(
  env: PipelineSettings & { ENV?: string | undefined; BODIES: OutboxBucket },
): SendRaw {
  if (isTestEnvironment(env.ENV)) return (input) => storeInTestOutbox(env.BODIES, input);
  const sesConfig = readSesConfig(env);
  return (input) => sendRawEmail(sesConfig, input);
}
