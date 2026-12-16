import { describe, it, expect } from "vitest";
import { fileHandledMessages, LABELS, type FilingClient } from "./filing";
import type { AutopilotOutcome } from "../db";

const SINCE = new Date("2026-12-14T00:00:00Z");

function mailbox(messages: { id: string; received?: string; size?: number }[], canMove = true) {
  const moves: [string, string][] = [];
  const client: FilingClient = {
    capabilities: new Map(canMove ? [["MOVE", true]] : []),
    search: async () => messages.map((_, i) => i + 1),
    fetchOne: async (uid) => {
      const m = messages[Number(uid) - 1]!;
      return { size: m.size ?? 1000, internalDate: new Date(m.received ?? "2026-12-15T12:00:00Z"), envelope: { messageId: m.id } };
    },
    mailboxCreate: async () => ({}),
    messageMove: async (uid, path) => {
      moves.push([messages[Number(uid) - 1]!.id, path]);
      return {};
    },
  };
  return { client, moves };
}

const outcomes: Record<string, AutopilotOutcome> = {
  "<reviewed>": "REVIEWED",
  "<held>": "HELD",
  "<duplicate>": "DUPLICATE",
  "<rejected>": "REJECTED",
  "<failed>": "FAILED",
  "<ignored>": "IGNORED",
};
const lookup = async (id: string) => outcomes[id] ?? null;

describe("fileHandledMessages", () => {
  it("moves each outcome to its label", async () => {
    const { client, moves } = mailbox(Object.keys(outcomes).map((id) => ({ id })));
    expect(await fileHandledMessages(client, lookup, SINCE)).toBe(6);
    expect(moves).toEqual([
      ["<reviewed>", LABELS.processed],
      ["<held>", LABELS.processed],
      ["<duplicate>", LABELS.processed],
      ["<rejected>", LABELS.attention],
      ["<failed>", LABELS.attention],
      ["<ignored>", LABELS.ignored],
    ]);
  });

  it("leaves mail the hub has no record of in the inbox", async () => {
    const { client, moves } = mailbox([{ id: "<opened-by-a-person>" }]);
    expect(await fileHandledMessages(client, lookup, SINCE)).toBe(0);
    expect(moves).toEqual([]);
  });

  it("leaves mail from before autopilot was switched on alone", async () => {
    const { client, moves } = mailbox([{ id: "<reviewed>", received: "2026-11-01T00:00:00Z" }]);
    await fileHandledMessages(client, lookup, SINCE);
    expect(moves).toEqual([]);
  });

  it("files a message too large to read under Needs attention", async () => {
    const { client, moves } = mailbox([{ id: "<huge>", size: 40 * 1024 * 1024 }]);
    await fileHandledMessages(client, lookup, SINCE);
    expect(moves).toEqual([["<huge>", LABELS.attention]]);
  });

  it("refuses to file at all if the server would need copy-and-delete", async () => {
    const { client, moves } = mailbox([{ id: "<reviewed>" }], false);
    await expect(fileHandledMessages(client, lookup, SINCE)).rejects.toThrow(/nothing was filed/);
    expect(moves).toEqual([]);
  });
});
