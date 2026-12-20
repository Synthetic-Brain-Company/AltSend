export type SenderDomainConfig = {
  // Free-mailbox domains (such as gmail.com) that may never be a sender.
  // The list comes from settings. It is not written in code.
  freeMailboxDomains: readonly string[];
};

export type SenderDomainCheck = { ok: true } | { ok: false; code: "sender_domain_not_allowed" };

// A free mailbox, or any subdomain of one, may not send. The check ignores letter case.
export function checkSenderDomain(domain: string, config: SenderDomainConfig): SenderDomainCheck {
  const name = domain.trim().toLowerCase();
  for (const listed of config.freeMailboxDomains) {
    const free = listed.trim().toLowerCase();
    if (free === "") continue;
    if (name === free || name.endsWith(`.${free}`)) {
      return { ok: false, code: "sender_domain_not_allowed" };
    }
  }
  return { ok: true };
}
