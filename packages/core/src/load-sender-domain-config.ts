import { type Db, freeMailboxDomains } from "@altsend/db";
import type { SenderDomainConfig } from "@altsend/safeguards";

// Reads the free-mailbox list from the database, so the list can change without a new release
// (D-025 item 14, D-027). `sendTransactional` and `createSenderIdentity` call it themselves (D-028).
// Call it for each request and do not keep the answer: a change to the list then takes effect
// at once. Postgres is the source. A copy in KV could be a minute old.
//
// An empty list throws. An empty list would let a free mailbox send, and a missing list is a
// mistake in our own setup, so it must stop loudly and not pass quietly.
export async function loadSenderDomainConfig(db: Pick<Db, "select">): Promise<SenderDomainConfig> {
  const rows = await db.select({ domain: freeMailboxDomains.domain }).from(freeMailboxDomains);
  if (rows.length === 0) {
    throw new Error(
      "The free-mailbox list is empty, so free mailbox senders would not be refused. Load the starting list first.",
    );
  }
  return { freeMailboxDomains: rows.map((row) => row.domain) };
}
