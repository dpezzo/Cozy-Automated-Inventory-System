/**
 * Turns a mailbox error into something an admin can act on. The IMAP library reports almost every
 * server refusal as just "Command failed"; the real reason is in extra fields on the error.
 * Never includes the password: these fields only carry the server's reply.
 */
export function describeMailboxError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const e = err as Error & { authenticationFailed?: boolean; responseText?: string; serverResponseCode?: string; responseStatus?: string; code?: string };
  const reply = [e.serverResponseCode, e.responseText].filter(Boolean).join(" ");
  const said = reply ? ` The mail server said: ${reply}` : "";
  if (e.authenticationFailed) {
    return `The mailbox refused the sign-in. Check AUTOPILOT_IMAP_USER and the app password in AUTOPILOT_IMAP_PASSWORD.${said}`;
  }
  return `${e.message}${e.code ? ` (${e.code})` : ""}.${said}`;
}
