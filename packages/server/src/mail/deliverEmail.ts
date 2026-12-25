import type { Resend } from "resend";
import { getRepository } from "../db";

/** Domains reserved for examples and testing (RFC 2606 / 6761). Nothing sent there can arrive. */
const PLACEHOLDER_DOMAIN = /@(?:[^@]+\.)?(?:example\.(?:com|net|org)|example|invalid|test|localhost)$/i;

export function isPlaceholderAddress(address: string): boolean {
  return PLACEHOLDER_DOMAIN.test(address.trim());
}

export interface OutgoingEmail {
  to: string[];
  subject: string;
  html: string;
  text: string;
  /** Extra message headers (for example the marker that lets the autopilot recognise its own reports). */
  headers?: Record<string, string>;
}

async function recordFailure(subject: string, to: string[], error: string): Promise<void> {
  console.error(`Failed to send "${subject}":`, error);
  try {
    await getRepository().insertAuditLog({
      actorId: null,
      action: "EMAIL_SEND_FAILED",
      entityType: "system",
      entityId: null,
      details: { subject, to, error },
    });
  } catch (err) {
    console.error("Could not record the failed email:", err instanceof Error ? err.message : err);
  }
}

/**
 * Sends one app email. Placeholder addresses are left off so they can't spoil the
 * send for everyone else, and a refusal is written to the Activity Log. Resend
 * reports a refusal in its return value rather than by throwing, so both paths
 * are checked. Never throws.
 */
export async function deliverEmail(resend: Resend, email: OutgoingEmail): Promise<void> {
  const to = email.to.filter((address) => !isPlaceholderAddress(address));
  if (to.length === 0) {
    await recordFailure(email.subject, email.to, "No deliverable recipient address.");
    return;
  }
  try {
    const result = await resend.emails.send({
      from: process.env.EMAIL_FROM_ADDRESS || "onboarding@resend.dev",
      to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      ...(email.headers ? { headers: email.headers } : {}),
    });
    if (result?.error) await recordFailure(email.subject, to, result.error.message);
  } catch (err) {
    await recordFailure(email.subject, to, err instanceof Error ? err.message : "Unknown error.");
  }
}
