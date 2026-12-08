// The owner's trusted-recipient list: a send or forward whose every recipient is on it needs no approval.

export interface TrustedList {
  domains: Set<string>;
  addresses: Set<string>;
}

/**
 * The list is one string of entries separated by commas, semicolons or whitespace. An entry with an @ in it is an
 * address, and an entry without one, or with only a leading @, is a domain. Entries compare without regard to case.
 * Anything but a string, such as a SecretRef that did not resolve, trusts nothing.
 */
export function parseTrustedList(value: unknown): TrustedList {
  const domains = new Set<string>();
  const addresses = new Set<string>();
  if (typeof value === "string") {
    for (const raw of value.split(/[\s,;]+/)) {
      const entry = raw.trim().toLowerCase();
      if (!entry) continue;
      const domain = entry.startsWith("@") ? entry.slice(1) : entry;
      if (domain.includes("@")) addresses.add(entry);
      else if (domain) domains.add(domain);
    }
  }
  return { domains, addresses };
}

export function isEmptyList(list: TrustedList | undefined): boolean {
  return !list || (list.domains.size === 0 && list.addresses.size === 0);
}

/**
 * An address is trusted when the list holds that exact address, or holds the domain that is the whole part after its
 * @. Anything but a single-@ address with no whitespace is untrusted, so a subdomain is not trusted by its parent.
 */
export function isTrustedAddress(address: unknown, list: TrustedList): boolean {
  if (typeof address !== "string") return false;
  const value = address.trim().toLowerCase();
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@") || at === value.length - 1 || /\s/.test(value)) {
    return false;
  }
  return list.addresses.has(value) || list.domains.has(value.slice(at + 1));
}

/** Whether a call that names recipients may skip approval: at least one recipient, and every one trusted. */
export function allTrusted(recipients: string[] | null, list: TrustedList): boolean {
  if (isEmptyList(list) || recipients === null || recipients.length === 0) return false;
  return recipients.every((address) => isTrustedAddress(address, list));
}

/** A log line with the list's counts only, never an entry. */
export function describeTrustedList(list: TrustedList): string {
  if (isEmptyList(list)) return "mail-approval: no trusted-recipient list; every send asks";
  return `mail-approval: trusted-recipient list holds ${list.domains.size} domains and ${list.addresses.size} addresses`;
}
