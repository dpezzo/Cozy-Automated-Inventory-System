import { describe, it, expect } from "vitest";
import { environmentOf, isChatTarget, loadOriginMap, resolveTarget, storeOf, targetLabel } from "./targets";

describe("resolveTarget", () => {
  it("maps each known website to its own target", () => {
    expect(resolveTarget("https://alpinedryers.com")).toBe("alpine-live");
    expect(resolveTarget("https://www.alpinedryers.com")).toBe("alpine-live");
    expect(resolveTarget("https://dev.alpinedryers.com")).toBe("alpine-dev");
    expect(resolveTarget("https://cozywinters.com")).toBe("cozy-live");
    expect(resolveTarget("https://www.cozywinters.com")).toBe("cozy-live");
    expect(resolveTarget("https://dev.cozywinters.com")).toBe("cozy-dev");
  });

  it("ignores letter case in the host", () => {
    expect(resolveTarget("https://DEV.AlpineDryers.com")).toBe("alpine-dev");
  });

  it("refuses a missing, malformed, unlisted, non-https or odd-port origin", () => {
    expect(resolveTarget(undefined)).toBeNull();
    expect(resolveTarget("")).toBeNull();
    expect(resolveTarget("not a url")).toBeNull();
    expect(resolveTarget("https://evil.example.com")).toBeNull();
    expect(resolveTarget("http://alpinedryers.com")).toBeNull();
    expect(resolveTarget("https://alpinedryers.com:8443")).toBeNull();
  });

  it("does not match a host that only contains a known host", () => {
    expect(resolveTarget("https://alpinedryers.com.evil.example")).toBeNull();
    expect(resolveTarget("https://notalpinedryers.com")).toBeNull();
  });
});

describe("loadOriginMap", () => {
  it("adds valid extra origins and ignores bad ones", () => {
    const map = loadOriginMap('{"Preview.Example.com":"alpine-dev","bad.example.com":"nonsense"}');
    expect(resolveTarget("https://preview.example.com", map)).toBe("alpine-dev");
    expect(resolveTarget("https://bad.example.com", map)).toBeNull();
    expect(resolveTarget("https://alpinedryers.com", map)).toBe("alpine-live");
  });

  it("keeps the built-in list when the extra value is not valid JSON", () => {
    const map = loadOriginMap("{oops");
    expect(resolveTarget("https://dev.cozywinters.com", map)).toBe("cozy-dev");
  });
});

describe("target helpers", () => {
  it("splits a target into store and environment and labels it", () => {
    expect(storeOf("alpine-dev")).toBe("alpine");
    expect(storeOf("cozy-live")).toBe("cozy");
    expect(environmentOf("alpine-dev")).toBe("dev");
    expect(environmentOf("cozy-live")).toBe("live");
    expect(targetLabel("alpine-live")).toBe("ALPINE LIVE");
    expect(targetLabel("cozy-dev")).toBe("COZY TEST ONLY");
  });

  it("recognizes only the four targets", () => {
    expect(isChatTarget("alpine-live")).toBe(true);
    expect(isChatTarget("live")).toBe(false);
    expect(isChatTarget(undefined)).toBe(false);
  });
});
