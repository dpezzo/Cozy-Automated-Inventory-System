import { describe, it, expect, vi } from "vitest";

vi.mock("../db", () => ({ getRepository: () => ({ getAppSetting: async () => null, setAppSetting: async () => undefined }) }));
import { renderCapAlert } from "./capAlerts";

describe("spending alert email", () => {
  const info = { spendUsd: 25.4, capUsd: 25, hardStopUsd: 35 };

  it("says the bots are still answering when the cap is reached", () => {
    const m = renderCapAlert({ ...info, level: "cap" }, "https://hub.example.test/");
    expect(m.subject).toContain("$25.00 monthly cap");
    expect(m.text).toContain("still answering");
    expect(m.text).toContain("$35.00");
    expect(m.text).toContain("https://hub.example.test/chatbot");
    expect(m.html).toContain('href="https://hub.example.test/chatbot"');
  });

  it("says the bots stopped at the hard stop", () => {
    const m = renderCapAlert({ ...info, spendUsd: 35.1, level: "hard" }, "https://hub.example.test");
    expect(m.subject).toContain("stopped answering");
    expect(m.text).toContain("have stopped answering");
  });

  it("uses no em dashes", () => {
    for (const level of ["cap", "hard"] as const) {
      const m = renderCapAlert({ ...info, level }, "https://hub.example.test");
      expect(m.subject + m.text + m.html).not.toContain("\u2014");
    }
  });
});
