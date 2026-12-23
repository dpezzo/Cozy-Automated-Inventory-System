import { describe, it, expect } from "vitest";
import { thinkingOff } from "./model";
import { costUsd } from "./pricing";

describe("turning thinking off", () => {
  it("sends the value each model accepts", () => {
    expect(thinkingOff("claude-haiku-5-5")).toEqual({ type: "disabled" });
    expect(thinkingOff("claude-sonnet-5-5")).toEqual({ type: "between_tools" });
  });
});

describe("model prices", () => {
  it("prices cached input at a tenth of the input price for Sonnet 5.5 and Haiku 5.5", () => {
    const cached = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 1_000_000 };
    expect(costUsd("claude-sonnet-5-5", cached)).toBeCloseTo(0.1, 6);
    expect(costUsd("claude-haiku-5-5", cached)).toBeCloseTo(0.01, 6);
  });
});
