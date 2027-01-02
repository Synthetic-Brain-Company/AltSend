import { activityLogEntries, and, contacts, type Db, eq, ne, suppressions } from "@altsend/db";
import { normalizeEmail } from "./email.js";
import type { Actor, ServiceError } from "./send-transactional.js";

export type SuppressionReason = "unsubscribe" | "bounce" | "complaint" | "manual" | "soft_bounce";

// What each reason blocks. An unsubscribe or a run of soft bounces (D-135) blocks marketing only.
// A bounce, a complaint or a manual entry blocks all mail. The reason picks the scope, so a caller cannot get it wrong.
const SCOPE_BY_REASON = {
  unsubscribe: "marketing",
  bounce: "all",
  complaint: "all",
  manual: "all",
  soft_bounce: "marketing",
} as const satisfies Record<SuppressionReason, "all" | "marketing">;

export type SuppressAddressInput = {
  accountId: string;
  actor: Actor;
  email: string;
  reason: SuppressionReason;
};

export type SuppressAddressResult =
  | { ok: true; suppressionId: string; alreadySuppressed: boolean }
  | { ok: false; error: ServiceError };

// Stops mail to one address in one account, at once. Safe to call twice.
// An unsubscribe stops marketing only. A bounce or complaint stops all mail.
// Nothing here removes a suppression, and the first reason stays, with one exception: a
// bounce, complaint or manual entry on an unsubscribed address widens it to all mail, and the
// reason becomes the new one. The activity log keeps both.
// An unsubscribe also marks an existing contact as unsubscribed.
// The activity log names rows by ID and never holds an address.
//
// Who may call this is checked by the callers: `address-control.ts`, `address-bulk.ts` and
// `unsubscribe-by-message.ts`.
export async function suppressAddress(
  db: Db,
  input: SuppressAddressInput,
): Promise<SuppressAddressResult> {
  const email = normalizeEmail(input.email);
  if (email === null) {
    return {
      ok: false,
      error: {
        code: "invalid_email",
        message: "The email address is not valid. Fix it and try again.",
        field: "email",
      },
    };
  }

  const { accountId, actor, reason } = input;
  const scope = SCOPE_BY_REASON[reason];
  const entry = (action: string, targetType: string, targetId: string) => ({
    accountId,
    actorType: actor.type,
    actorId: actor.id ?? null,
    action,
    targetType,
    targetId,
  });

  return db.transaction(async (tx): Promise<SuppressAddressResult> => {
    const [created] = await tx
      .insert(suppressions)
      .values({ accountId, email, reason, scope })
      .onConflictDoNothing()
      .returning({ id: suppressions.id });

    let suppressionId = created?.id;
    if (created) {
      await tx
        .insert(activityLogEntries)
        .values(entry("address.suppressed", "suppression", created.id));
    } else {
      const [existing] = await tx
        .select({ id: suppressions.id })
        .from(suppressions)
        .where(and(eq(suppressions.accountId, accountId), eq(suppressions.email, email)));
      suppressionId = existing?.id;
    }
    if (suppressionId === undefined) throw new Error("Suppression was not saved.");

    // An earlier unsubscribe blocks marketing only. A worse reason must block everything.
    if (created === undefined && scope === "all") {
      const [widened] = await tx
        .update(suppressions)
        .set({ scope: "all", reason })
        .where(
          and(
            eq(suppressions.accountId, accountId),
            eq(suppressions.email, email),
            eq(suppressions.scope, "marketing"),
          ),
        )
        .returning({ id: suppressions.id });
      if (widened) {
        await tx
          .insert(activityLogEntries)
          .values(entry("address.suppression_widened", "suppression", widened.id));
      }
    }

    if (reason === "unsubscribe") {
      const changed = await tx
        .update(contacts)
        .set({ subscriptionStatus: "unsubscribed" })
        .where(
          and(
            eq(contacts.accountId, accountId),
            eq(contacts.email, email),
            // Only count a real change, so the log shows what happened.
            ne(contacts.subscriptionStatus, "unsubscribed"),
          ),
        )
        .returning({ id: contacts.id });
      for (const contact of changed) {
        await tx
          .insert(activityLogEntries)
          .values(entry("contact.unsubscribed", "contact", contact.id));
      }
    }

    return { ok: true, suppressionId, alreadySuppressed: created === undefined };
  });
}
