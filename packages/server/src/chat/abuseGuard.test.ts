import { describe, it, expect } from "vitest";
import { AbuseGuard } from "./abuseGuard";

function clocked() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

describe("abuse guard", () => {
  it("limits one visitor to a set number of chats per hour", () => {
    const c = clocked();
    const g = new AbuseGuard(3, 5, 600_000, 3_600_000, c.now);
    expect([g.allowHourly("a"), g.allowHourly("a"), g.allowHourly("a"), g.allowHourly("a")]).toEqual([true, true, true, false]);
    expect(g.allowHourly("b")).toBe(true); // another visitor is unaffected
    c.advance(3_600_001);
    expect(g.allowHourly("a")).toBe(true);
  });

  it("blocks a visitor for an hour after five strikes in ten minutes", () => {
    const c = clocked();
    const g = new AbuseGuard(60, 5, 600_000, 3_600_000, c.now);
    for (let i = 0; i < 4; i++) expect(g.strike("a")).toBe(false);
    expect(g.isBlocked("a")).toBe(false);
    expect(g.strike("a")).toBe(true);
    expect(g.isBlocked("a")).toBe(true);
    expect(g.isBlocked("b")).toBe(false);
    c.advance(3_599_000);
    expect(g.isBlocked("a")).toBe(true);
    c.advance(2_000);
    expect(g.isBlocked("a")).toBe(false);
  });

  it("forgets old strikes, so a few slips spread over time never block anyone", () => {
    const c = clocked();
    const g = new AbuseGuard(60, 5, 600_000, 3_600_000, c.now);
    for (let i = 0; i < 4; i++) { g.strike("a"); c.advance(200_000); }
    expect(g.strike("a")).toBe(false);
    expect(g.isBlocked("a")).toBe(false);
  });

  it("blocks at once when told to (the hidden-field trap)", () => {
    const g = new AbuseGuard();
    g.block("a");
    expect(g.isBlocked("a")).toBe(true);
  });
});
