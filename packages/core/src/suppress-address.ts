import { activityLogEntries, and, contacts, type Db, eq, ne, suppressions } from "@altsend/db";
import { normalizeEmail } from "./email.js";
import type { Actor, ServiceError } from "./send-transactional.js";

export type SuppressionReason = "unsubscribe" | "bounce" | "complaint" | "manual";

export type SuppressAddressInput = {
  accountId: string;
  actor: Actor;
  email: string;
  reason: SuppressionReason;
};

export type SuppressAddressResult =
  | { ok: true; suppressionId: string; alreadySuppressed: boolean }
  | { ok: false; error: ServiceError };

// Stops all mail to one address in one account, at once. Safe to call twice.
// Nothing here removes a suppression, and the first reason stays.
// An unsubscribe also marks an existing contact as unsubscribed.
// The activity log names rows by ID and never holds an address.
//
// Not done here yet: who may call this. Roles and key scopes arrive with auth.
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
      .values({ accountId, email, reason })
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
