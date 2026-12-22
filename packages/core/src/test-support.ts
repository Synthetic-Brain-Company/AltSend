import { type Db, freeMailboxDomains, sql } from "@altsend/db";

// For tests only. Runs `run` while the free-mailbox table looks empty, then rolls everything back,
// so the real list is never lost, even when the code under test is wrong.
//
// The table lock stops a test file that runs at the same time from adding a row while this runs.
// Without it, that row could show up in the middle of the test and hide the empty list.
export async function withEmptyFreeMailboxList<T>(db: Db, run: (db: Db) => Promise<T>): Promise<T> {
  const rollback = new Error("Roll back on purpose.");
  let outcome: { value: T } | undefined;
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`lock table free_mailbox_domains in exclusive mode`);
      await tx.delete(freeMailboxDomains);
      // A transaction has the same methods that the send functions use, but it is a different type.
      outcome = { value: await run(tx as unknown as Db) };
      throw rollback;
    })
    .catch((error: unknown) => {
      if (error !== rollback) throw error;
    });
  if (outcome === undefined) throw new Error("The test code did not finish.");
  return outcome.value;
}
