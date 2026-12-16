import type { AutopilotOutcome } from "../db";
import { fallbackMessageId, MAX_MESSAGE_BYTES } from "./inbox";

/**
 * Files handled email out of the inbox into one of three labels. It only ever
 * MOVES messages: nothing here deletes, trashes or expunges.
 */
export const LABELS = {
  processed: "Hub/Processed",
  attention: "Hub/Needs attention",
  ignored: "Hub/Ignored",
} as const;

type Label = (typeof LABELS)[keyof typeof LABELS];

const LABEL_FOR_OUTCOME: Record<AutopilotOutcome, Label> = {
  REVIEWED: LABELS.processed,
  HELD: LABELS.processed,
  DUPLICATE: LABELS.processed,
  REJECTED: LABELS.attention,
  FAILED: LABELS.attention,
  IGNORED: LABELS.ignored,
};

interface FetchedMeta {
  size?: number;
  internalDate?: Date | string;
  envelope?: { messageId?: string; subject?: string; date?: Date; from?: { address?: string }[] };
}

/** The few ImapFlow calls filing needs, so tests can pass a fake. */
export interface FilingClient {
  capabilities: Map<string, unknown>;
  search(query: { seen: boolean }, options: { uid: true }): Promise<number[] | false | undefined>;
  fetchOne(uid: string, query: { envelope: true; size: true; internalDate: true }, options: { uid: true }): Promise<FetchedMeta | false | undefined>;
  mailboxCreate(path: string): Promise<unknown>;
  messageMove(uid: string, path: string, options: { uid: true }): Promise<unknown>;
}

export type OutcomeLookup = (messageId: string) => Promise<AutopilotOutcome | null>;

/**
 * Moves every read message in the open INBOX that autopilot has dealt with into
 * its label, and returns how many it moved. A read message with no recorded
 * outcome (someone opened it before the hub saw it) is left where it is, as is
 * anything from before autopilot was switched on.
 */
export async function fileHandledMessages(client: FilingClient, outcomeFor: OutcomeLookup, since: Date | null): Promise<number> {
  const uids = (await client.search({ seen: true }, { uid: true })) || [];
  if (uids.length === 0) return 0;
  // Without MOVE the library would imitate it with copy + delete + expunge, which we never want.
  if (!client.capabilities.has("MOVE")) throw new Error("The mail server does not support moving messages, so nothing was filed.");

  const ready = new Set<Label>();
  let moved = 0;
  for (const uid of uids) {
    const meta = await client.fetchOne(String(uid), { envelope: true, size: true, internalDate: true }, { uid: true });
    if (!meta) continue;
    const received = meta.internalDate ? new Date(meta.internalDate) : null;
    if (since !== null && received !== null && received.getTime() < since.getTime()) continue;

    let label: Label;
    if ((meta.size ?? 0) > MAX_MESSAGE_BYTES) {
      label = LABELS.attention; // too large to read, so there is no recorded outcome
    } else {
      const env = meta.envelope ?? {};
      const id = env.messageId?.trim() || fallbackMessageId(env.from?.[0]?.address?.toLowerCase() ?? null, env.subject ?? null, env.date ?? received, meta.size ?? 0);
      const outcome = await outcomeFor(id);
      if (outcome === null) continue;
      label = LABEL_FOR_OUTCOME[outcome];
    }

    if (!ready.has(label)) {
      // Fails harmlessly when the label already exists; a real problem shows up on the move below.
      await client.mailboxCreate(label).catch(() => undefined);
      ready.add(label);
    }
    if (!(await client.messageMove(String(uid), label, { uid: true }))) throw new Error(`Could not move an email to "${label}".`);
    moved++;
  }
  return moved;
}
