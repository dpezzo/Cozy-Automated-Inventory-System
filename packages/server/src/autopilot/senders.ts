/**
 * Splits a comma/semicolon/newline separated list of approved senders into a clean, lower-cased, de-duplicated list.
 * An entry is either one address (cale@delutti.com) or a whole domain (@olliix.com). "*@olliix.com" is accepted as a
 * way of typing the same domain entry and is stored as "@olliix.com".
 */
export function parseSenderList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,;\n]/)) {
    let entry = part.trim().toLowerCase();
    if (entry.startsWith("*@")) entry = entry.slice(1);
    if (entry) seen.add(entry);
  }
  return [...seen];
}

/** True for a whole-domain entry such as "@olliix.com". */
export function isDomainEntry(entry: string): boolean {
  return entry.startsWith("@");
}

/**
 * Free mail services where anyone can open a mailbox. Approving a whole domain here would approve the world, so a
 * domain entry is refused for these; approve the single address instead.
 */
const SHARED_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com",
  "aol.com", "icloud.com", "me.com", "mac.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "zoho.com",
]);

export function isSharedMailDomain(domain: string): boolean {
  return SHARED_MAIL_DOMAINS.has(domain.replace(/^@/, "").toLowerCase());
}

/**
 * A sender is approved when the address is listed exactly, or when its domain is listed as "@domain".
 * A domain entry covers that exact domain only, not its subdomains (@olliix.com does not cover x@mail.olliix.com).
 * The DMARC check that runs after this (passesAuthentication) is what stops a forged From address.
 */
export function isSenderApproved(sender: string | null | undefined, approved: string[]): boolean {
  if (!sender) return false;
  const address = sender.trim().toLowerCase();
  if (approved.includes(address)) return true;
  const at = address.lastIndexOf("@");
  if (at < 1) return false;
  const domain = address.slice(at);
  return approved.some((entry) => isDomainEntry(entry) && entry === domain);
}

/**
 * True only when the receiving mail server (Google) recorded a passing DMARC
 * result, meaning the From address was not forged. A missing header counts as a
 * failure: an unverifiable message must never be trusted just because it names
 * an approved sender. Only the first (most recently added, i.e. our own
 * server's) Authentication-Results header is consulted, since earlier hops
 * could be written by the sender.
 */
export function passesAuthentication(authResults: string | string[] | null | undefined): boolean {
  const header = Array.isArray(authResults) ? authResults[0] : authResults;
  if (!header) return false;
  return /\bdmarc=pass\b/i.test(header);
}

/** The addresses this server itself reads from or sends from. Mail from these must never be answered. */
export function ownMailboxAddresses(env: NodeJS.ProcessEnv = process.env): string[] {
  const found = new Set<string>();
  const add = (value: string | undefined) => {
    const match = value?.match(/[^\s<>"',;]+@[^\s<>"',;]+/);
    if (match) found.add(match[0].toLowerCase());
  };
  add(env.AUTOPILOT_IMAP_USER);
  add(env.EMAIL_FROM_ADDRESS);
  for (const extra of (env.AUTOPILOT_OWN_ADDRESSES ?? "").split(/[,;\s]+/)) add(extra);
  return [...found];
}

/**
 * Whether the sender may get a copy of the report. Never for mail that came
 * through a mailing list or Google group (which relabels the sender as the group
 * address, so the copy would land back in the mailbox), nor for our own addresses.
 */
export function shouldCopySender(message: { from: string | null; viaMailingList?: boolean }, own: string[] = ownMailboxAddresses()): boolean {
  if (!message.from || message.viaMailingList) return false;
  return !own.includes(message.from.trim().toLowerCase());
}
