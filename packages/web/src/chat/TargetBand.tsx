import type { ReactNode } from "react";
import { AlertTriangle, FlaskConical } from "lucide-react";
import { environmentOf, storeOf, type ChatTarget } from "./chatApi";

// Fixed hex values, not theme tokens, so the band reads the same in light and dark mode (the hub's Miva-site banner
// does the same). The color says WHICH WEBSITE: the same two colors each store's chat window already uses (white text
// reaches 4.5:1 on both). It deliberately says nothing about live or test: that is the badge and the stripes, which
// still show in a black-and-white screenshot.
export const STORE_BG = { alpine: "#c94a0a", cozy: "#9d1c20" } as const;
const STORE_NAME = { alpine: "Alpine Dryers", cozy: "CozyWinters" } as const;
// White logos (served from /public) sized so both read at a similar visual weight: CozyWinters is a wide wordmark,
// Alpine's is a stacked mark.
const STORE_LOGO = {
  alpine: { src: "/chat-logo-alpine-white.svg", height: 38 },
  cozy: { src: "/chat-logo-cozy-white.svg", height: 22 },
} as const;

/**
 * The strip at the top of every chatbot screen that says which of the four targets is on screen. Never dismissible.
 * Color = which website. Solid band with a LIVE badge = real customers see this. Diagonal stripes with a TEST ONLY
 * badge = test copy. The Live/Test switch is the link on the right (the same place the inventory banner keeps
 * "Switch connection"); the website switch sits underneath as children.
 */
export function TargetBand({
  target,
  onSwitchEnvironment,
  children,
}: {
  target: ChatTarget;
  onSwitchEnvironment?: () => void;
  children?: ReactNode;
}) {
  const live = environmentOf(target) === "live";
  const storeKey = storeOf(target);
  const store = STORE_NAME[storeKey];
  const color = STORE_BG[storeKey];
  return (
    <div
      role="status"
      data-testid="target-band"
      data-store={storeKey}
      data-environment={live ? "live" : "dev"}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        padding: "10px 72px 12px 16px",
        borderRadius: "var(--radius-md)",
        marginBottom: 14,
        color: "#ffffff",
        background: live ? color : `repeating-linear-gradient(135deg, rgba(0,0,0,0.28) 0 14px, rgba(0,0,0,0) 14px 28px), ${color}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span
          data-testid="target-badge"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "2px 9px",
            borderRadius: 999,
            fontWeight: 800,
            fontSize: 12,
            letterSpacing: 0.6,
            flex: "none",
            background: live ? "#ffffff" : "#111111",
            color: live ? color : "#ffffff",
          }}
        >
          {live ? <AlertTriangle size={14} aria-hidden /> : <FlaskConical size={14} aria-hidden />}
          {live ? "LIVE" : "TEST ONLY"}
        </span>
        {/* The store's own logo (white version) says which website this is; alt text carries the name for screen readers. */}
        <img src={STORE_LOGO[storeKey].src} alt={store} height={STORE_LOGO[storeKey].height} style={{ display: "block", flex: "none" }} />
        <span style={{ fontSize: 13 }}>
          {live
            ? `Real customers on the ${store} website see these chats and answers.`
            : `Test chats from the ${store} test website only. Customers never see this.`}
        </span>
        {onSwitchEnvironment && (
          <button
            type="button"
            onClick={onSwitchEnvironment}
            style={{
              marginLeft: "auto",
              flex: "none",
              background: "none",
              border: 0,
              padding: 0,
              color: "#ffffff",
              fontWeight: 600,
              fontSize: 13,
              textDecoration: "underline",
              cursor: "pointer",
            }}
          >
            {live ? "Switch to Test" : "Switch to Live"}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
