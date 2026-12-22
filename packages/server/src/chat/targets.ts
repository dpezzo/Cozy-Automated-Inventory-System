/**
 * The four places a chat can come from: Alpine or Cozy, live or dev. The target is decided by the website the
 * request came from (its Origin header), never by anything the visitor or an admin types, so a dev page can
 * never write into live transcripts. An origin that is not listed is refused.
 */
export const CHAT_TARGETS = ["alpine-live", "alpine-dev", "cozy-live", "cozy-dev"] as const;
export type ChatTarget = (typeof CHAT_TARGETS)[number];
export type ChatStore = "alpine" | "cozy";
export type ChatEnvironment = "live" | "dev";

const DEFAULT_ORIGINS: Record<string, ChatTarget> = {
  "alpinedryers.com": "alpine-live",
  "www.alpinedryers.com": "alpine-live",
  "dev.alpinedryers.com": "alpine-dev",
  "cozywinters.com": "cozy-live",
  "www.cozywinters.com": "cozy-live",
  "dev.cozywinters.com": "cozy-dev",
};

export function isChatTarget(value: unknown): value is ChatTarget {
  return typeof value === "string" && (CHAT_TARGETS as readonly string[]).includes(value);
}

export function storeOf(target: ChatTarget): ChatStore {
  return target.startsWith("alpine") ? "alpine" : "cozy";
}

export function environmentOf(target: ChatTarget): ChatEnvironment {
  return target.endsWith("-live") ? "live" : "dev";
}

export function targetLabel(target: ChatTarget): string {
  return `${storeOf(target).toUpperCase()} ${environmentOf(target) === "live" ? "LIVE" : "TEST ONLY"}`;
}

/** Extra hosts can be added with CHAT_EXTRA_ORIGINS, a JSON object such as {"preview.example.com":"alpine-dev"}. */
export function loadOriginMap(extraJson: string | undefined = process.env.CHAT_EXTRA_ORIGINS): Record<string, ChatTarget> {
  const map: Record<string, ChatTarget> = { ...DEFAULT_ORIGINS };
  if (!extraJson) return map;
  try {
    const extra = JSON.parse(extraJson) as Record<string, unknown>;
    for (const [host, target] of Object.entries(extra)) {
      if (isChatTarget(target)) map[host.trim().toLowerCase()] = target;
    }
  } catch {
    // Ignore malformed extra origins; the built-in list still applies.
  }
  return map;
}

/** Returns the target for an Origin header value, or null when the origin is missing, malformed, not https, or not listed. */
export function resolveTarget(origin: string | undefined, map: Record<string, ChatTarget> = loadOriginMap()): ChatTarget | null {
  if (!origin) return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.port !== "") return null;
  return map[url.hostname.toLowerCase()] ?? null;
}
