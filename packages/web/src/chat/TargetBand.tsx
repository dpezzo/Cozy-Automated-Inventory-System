import type { ReactNode } from "react";
import { AlertTriangle, FlaskConical } from "lucide-react";
import { environmentOf, storeOf, targetLabel, type ChatTarget } from "./chatApi";

// Fixed hex values, not theme tokens, so the band reads the same in light and dark mode (the hub's Miva-site banner
// does the same). Live is red and test is blue here on purpose: nothing about the chatbot should look like "fine".
export const LIVE_BG = "#b91c1c";
export const TEST_BG = "#1d4ed8";

/**
 * The strip at the top of every chatbot screen that says which of the four targets is on screen. Never dismissible.
 * The store and Live/Test switches sit inside it (as children), so the place you are and the way to change it are one thing.
 */
export function TargetBand({ target, children }: { target: ChatTarget; children?: ReactNode }) {
  const live = environmentOf(target) === "live";
  const store = storeOf(target) === "alpine" ? "Alpine Dryers" : "CozyWinters";
  return (
    <div
      role="status"
      data-testid="target-band"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        padding: "10px 72px 12px 16px",
        borderRadius: "var(--radius-md)",
        marginBottom: 14,
        background: live ? LIVE_BG : TEST_BG,
        color: "#ffffff",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {live ? <AlertTriangle size={18} style={{ flex: "none" }} aria-hidden /> : <FlaskConical size={18} style={{ flex: "none" }} aria-hidden />}
        <span style={{ fontWeight: 800, fontSize: 15, letterSpacing: 0.4 }}>{targetLabel(target)}</span>
        <span style={{ fontSize: 13 }}>
          {live
            ? `Real customers on the ${store} website see these chats and answers.`
            : `Test chats from the ${store} test website only. Customers never see this.`}
        </span>
      </div>
      {children}
    </div>
  );
}
