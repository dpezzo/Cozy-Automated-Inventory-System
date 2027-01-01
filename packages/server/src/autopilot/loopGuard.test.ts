import { describe, it, expect, beforeEach } from "vitest";
import { allowReport, getReportsPausedAt, isAutopilotReportSubject, isPriceComparisonSubject, MAX_REPORTS_PER_HOUR, resetReportThrottle, AUTOPILOT_REPORT_HEADER } from "./reportGuard";
import { ownMailboxAddresses, shouldCopySender } from "./senders";
import { messageFlagsFromHeaders } from "./inbox";

describe("isAutopilotReportSubject", () => {
  it("matches autopilot reports, including replies and forwards", () => {
    expect(isAutopilotReportSubject("Autopilot: Could not use this email")).toBe(true);
    expect(isAutopilotReportSubject("Autopilot: Would have been held for a person (FieldSheer/MobileWarming)")).toBe(true);
    expect(isAutopilotReportSubject("Re: Autopilot: Reviewed, nothing pushed")).toBe(true);
    expect(isAutopilotReportSubject("FWD: Re: autopilot: Ignored")).toBe(true);
  });
  it("does not match vendor mail", () => {
    expect(isAutopilotReportSubject("Fieldsheer Daily Inventory Feed")).toBe(false);
    expect(isAutopilotReportSubject("Fwd: Volt Heat Inventory - 2026-12-25")).toBe(false);
    expect(isAutopilotReportSubject("Please check the autopilot: it is slow")).toBe(false);
    expect(isAutopilotReportSubject(null)).toBe(false);
  });
});

describe("isPriceComparisonSubject", () => {
  it("matches the quarterly price comparison emails, including replies and forwards", () => {
    expect(isPriceComparisonSubject("Volt Heat Price Comparison - 2027-01-01")).toBe(true);
    expect(isPriceComparisonSubject("Warm & Safe Price Comparison - 2027-01-01")).toBe(true);
    expect(isPriceComparisonSubject("Fwd: volt heat price   comparison - 2027-04-01")).toBe(true);
  });
  it("does not match vendor inventory mail", () => {
    expect(isPriceComparisonSubject("Volt Heat Inventory - 2027-01-01")).toBe(false);
    expect(isPriceComparisonSubject("Dealer Inventory")).toBe(false);
    expect(isPriceComparisonSubject("Cozy Winters - GOBI Available Inventory")).toBe(false);
    expect(isPriceComparisonSubject(null)).toBe(false);
  });
});

describe("report cap per hour", () => {
  beforeEach(() => resetReportThrottle());

  it("allows the cap, then stops, and remembers when it stopped", () => {
    const t0 = Date.parse("2026-12-25T05:00:00Z");
    for (let i = 0; i < MAX_REPORTS_PER_HOUR; i++) expect(allowReport(t0 + i * 1000)).toBe(true);
    expect(getReportsPausedAt()).toBeNull();
    expect(allowReport(t0 + 60_000)).toBe(false);
    expect(getReportsPausedAt()).toBe(new Date(t0 + 60_000).toISOString());
    expect(allowReport(t0 + 120_000)).toBe(false);
  });

  it("starts again once the hour has passed", () => {
    const t0 = Date.parse("2026-12-25T05:00:00Z");
    for (let i = 0; i < MAX_REPORTS_PER_HOUR; i++) allowReport(t0);
    expect(allowReport(t0 + 1000)).toBe(false);
    expect(allowReport(t0 + 61 * 60 * 1000)).toBe(true);
    expect(getReportsPausedAt()).toBeNull();
  });
});

describe("ownMailboxAddresses / shouldCopySender", () => {
  it("collects the mailbox, the from address and any extras, lower-cased and without display names", () => {
    const own = ownMailboxAddresses({
      AUTOPILOT_IMAP_USER: "HubInventory@delutti.com",
      EMAIL_FROM_ADDRESS: "AIS Hub <noreply@hub.delutti.com>",
      AUTOPILOT_OWN_ADDRESSES: "inventory@delutti.com; other@delutti.com",
    } as NodeJS.ProcessEnv);
    expect(own.sort()).toEqual(["hubinventory@delutti.com", "inventory@delutti.com", "noreply@hub.delutti.com", "other@delutti.com"]);
  });

  it("copies an ordinary sender", () => {
    expect(shouldCopySender({ from: "cale@delutti.com" }, ["inventory@delutti.com"])).toBe(true);
  });
  it("never copies mail that came through a list or group", () => {
    expect(shouldCopySender({ from: "inventory@delutti.com", viaMailingList: true }, [])).toBe(false);
    expect(shouldCopySender({ from: "cale@delutti.com", viaMailingList: true }, [])).toBe(false);
  });
  it("never copies our own addresses, or a message with no sender", () => {
    expect(shouldCopySender({ from: "Inventory@Delutti.com" }, ["inventory@delutti.com"])).toBe(false);
    expect(shouldCopySender({ from: null }, [])).toBe(false);
  });
});

describe("messageFlagsFromHeaders", () => {
  const headers = (entries: Record<string, unknown>) => new Map(Object.entries(entries));
  it("flags group mail by its List-Id", () => {
    expect(messageFlagsFromHeaders(headers({ "list-id": { id: "inventory.delutti.com" } })).viaMailingList).toBe(true);
    expect(messageFlagsFromHeaders(headers({ precedence: "bulk" })).viaMailingList).toBe(true);
  });
  it("flags automatic replies but not scheduled feeds marked auto-generated", () => {
    expect(messageFlagsFromHeaders(headers({ "auto-submitted": "auto-replied" })).autoReplied).toBe(true);
    expect(messageFlagsFromHeaders(headers({ "auto-submitted": "auto-generated" })).autoReplied).toBe(false);
  });
  it("flags the autopilot's own report header", () => {
    expect(messageFlagsFromHeaders(headers({ [AUTOPILOT_REPORT_HEADER.toLowerCase()]: "1" })).isAutopilotReport).toBe(true);
  });
  it("flags nothing on plain mail", () => {
    expect(messageFlagsFromHeaders(headers({}))).toEqual({ viaMailingList: false, autoReplied: false, isAutopilotReport: false });
  });
});
