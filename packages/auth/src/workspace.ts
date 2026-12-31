import { accounts, activityLogEntries, type Db, eq, members, sql } from "@altsend/db";

// The workspace of a new person (D-139). Every person who signs up gets one, as its owner. The
// rest of the product only knows a person by the workspace and the role that this table gives.
//
// Safe to call twice: a person who has a workspace gets no second one. The lock is per person, so
// two calls at the same moment cannot both make one.
export async function ensureWorkspace(
  db: Db,
  person: { id: string; name: string },
): Promise<{ accountId: string; created: boolean }> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`workspace:${person.id}`}, 0))`,
    );
    const [existing] = await tx
      .select({ accountId: members.accountId })
      .from(members)
      .where(eq(members.userId, person.id))
      .limit(1);
    if (existing) return { accountId: existing.accountId, created: false };
    const [account] = await tx
      .insert(accounts)
      .values({ name: person.name })
      .returning({ id: accounts.id });
    if (!account) throw new Error("The workspace was not saved.");
    await tx.insert(members).values({ accountId: account.id, userId: person.id, role: "owner" });
    // The log names rows by ID. It never holds a name or an address.
    await tx.insert(activityLogEntries).values({
      accountId: account.id,
      actorType: "person",
      actorId: person.id,
      action: "account.created",
      targetType: "account",
      targetId: account.id,
    });
    return { accountId: account.id, created: true };
  });
}
