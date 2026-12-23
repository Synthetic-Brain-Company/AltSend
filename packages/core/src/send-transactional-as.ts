import type { Db } from "@altsend/db";
import type { KeyCaller } from "./api-keys.js";
import {
  type SendTransactionalDeps,
  type SendTransactionalInput,
  type SendTransactionalResult,
  sendTransactional,
} from "./send-transactional.js";

// What a door may give. There is no account and no actor: both come from the caller.
export type SendAsInput = Omit<SendTransactionalInput, "accountId" | "actor">;

// The send that doors call (D-034). It checks the caller's scope, takes the account from the
// caller, and writes the key as the actor. A door never passes an account of its own, so a key
// cannot send for another account. It does the same as `sendTransactional` after that.
export async function sendTransactionalAs(
  db: Db,
  caller: KeyCaller,
  input: SendAsInput,
  deps: SendTransactionalDeps,
): Promise<SendTransactionalResult> {
  if (!caller.scopes.includes("emails:send")) {
    return {
      ok: false,
      error: {
        code: "missing_scope",
        message: "This API key cannot send email. Use a key with the emails:send scope.",
      },
    };
  }
  return sendTransactional(
    db,
    { ...input, accountId: caller.accountId, actor: { type: "key", id: caller.keyId } },
    deps,
  );
}
