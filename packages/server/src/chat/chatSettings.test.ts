import { describe, it, expect, vi, beforeEach } from "vitest";

const store = new Map<string, string>();
vi.mock("../db", () => ({
  getRepository: () => ({
    getAppSetting: async (key: string) => store.get(key) ?? null,
    setAppSetting: async (key: string, value: string) => {
      store.set(key, value);
    },
  }),
}));

import { isChatEnabled, setChatEnabled } from "./chatSettings";

beforeEach(() => store.clear());

describe("chat on/off setting", () => {
  it("is off for every target until someone turns it on", async () => {
    expect(await isChatEnabled("alpine-live")).toBe(false);
    expect(await isChatEnabled("alpine-dev")).toBe(false);
    expect(await isChatEnabled("cozy-live")).toBe(false);
    expect(await isChatEnabled("cozy-dev")).toBe(false);
  });

  it("turns one target on without touching the others", async () => {
    await setChatEnabled("alpine-dev", true);
    expect(await isChatEnabled("alpine-dev")).toBe(true);
    expect(await isChatEnabled("alpine-live")).toBe(false);
    await setChatEnabled("alpine-dev", false);
    expect(await isChatEnabled("alpine-dev")).toBe(false);
  });
});
