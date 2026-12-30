import { FONT_STACKS, type ChatStyle } from "./chatApi";

/** A picture of the chat widget drawn from a look, so a change can be judged before it is saved. It does not talk to the bot. */
export function WidgetPreview({ style }: { style: ChatStyle }) {
  const r = style.cornerRadius;
  const side = style.position === "right" ? { right: 12 } : { left: 12 };
  const safeColor = (c: string, fallback: string) => (/^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback);
  const c = {
    primary: safeColor(style.primaryColor, "#1e1e1e"),
    primaryText: safeColor(style.primaryText, "#ffffff"),
    accent: safeColor(style.accentColor, "#b8460f"),
    accentText: safeColor(style.accentText, "#ffffff"),
    panel: safeColor(style.panelBackground, "#ffffff"),
    panelText: safeColor(style.panelText, "#1e1e1e"),
    user: safeColor(style.userBubble, "#1e1e1e"),
    userText: safeColor(style.userBubbleText, "#ffffff"),
    bot: safeColor(style.botBubble, "#f3f3f3"),
    botText: safeColor(style.botBubbleText, "#1e1e1e"),
  };
  const heading: React.CSSProperties = {
    fontFamily: FONT_STACKS[style.headingFontFamily === "same" ? style.fontFamily : style.headingFontFamily],
    textTransform: style.uppercaseHeadings ? "uppercase" : "none",
    letterSpacing: ".03em",
  };
  const bubble = (bg: string, fg: string, align: "flex-start" | "flex-end"): React.CSSProperties => ({
    alignSelf: align,
    maxWidth: "85%",
    background: bg,
    color: fg,
    padding: "8px 10px",
    borderRadius: Math.max(4, r - 2),
    fontSize: 13,
    lineHeight: 1.4,
  });
  return (
    <div
      aria-label="Preview of the chat widget"
      style={{ position: "relative", height: 470, background: "repeating-linear-gradient(45deg,#ececec,#ececec 10px,#f6f6f6 10px,#f6f6f6 20px)", borderRadius: 8, overflow: "hidden", fontFamily: FONT_STACKS[style.fontFamily] }}
    >
      <div style={{ position: "absolute", bottom: 64, width: 280, ...side, background: c.panel, color: c.panelText, borderRadius: r, boxShadow: "0 4px 18px rgba(0,0,0,.25)", overflow: "hidden", display: "flex", flexDirection: "column", height: 340 }}>
        <div style={{ background: c.primary, color: c.primaryText, padding: "10px 12px", display: "flex", alignItems: "center", gap: 8 }}>
          {style.avatarUrl ? <img src={style.avatarUrl} alt="" width={26} height={26} style={{ borderRadius: "50%", objectFit: "cover" }} /> : <span aria-hidden style={{ width: 26, height: 26, borderRadius: "50%", background: c.accent, display: "inline-block" }} />}
          <div style={{ minWidth: 0 }}>
            <strong style={{ fontSize: 14, display: "block", ...heading }}>{style.headerTitle || style.assistantName}</strong>
            <span style={{ fontSize: 11, opacity: 0.8 }}>{style.tagline}</span>
          </div>
        </div>
        <div style={{ flex: 1, padding: 10, display: "flex", flexDirection: "column", gap: 8, overflow: "hidden" }}>
          <div style={bubble(c.bot, c.botText, "flex-start")}>{style.greeting.split("{name}").join(style.assistantName)}</div>
          <div style={bubble(c.user, c.userText, "flex-end")}>How wide is the 6-pair?</div>
          <div style={bubble(c.bot, c.botText, "flex-start")}>The <span style={{ color: c.accent, fontWeight: 600, textDecoration: "underline" }}>PRO 6-pair</span> is 18 inches wide.</div>
          {style.buttonShape === "square" && <div style={{ ...heading, background: c.primary, color: c.primaryText, borderRadius: 8, padding: "7px 8px", fontSize: 11, fontWeight: 700, textAlign: "center" }}>Go to Contact Form</div>}
        </div>
        <div style={{ display: "flex", gap: 6, padding: 8, borderTop: "1px solid rgba(0,0,0,.12)" }}>
          <div style={{ flex: 1, border: "1px solid rgba(0,0,0,.25)", borderRadius: Math.max(4, r - 4), padding: "6px 8px", fontSize: 12, opacity: 0.7 }}>Ask about our dryers...</div>
          <div style={{ background: c.accent, color: c.accentText, borderRadius: Math.max(4, r - 4), padding: "6px 10px", fontSize: 12, fontWeight: 700 }}>Send</div>
        </div>
      </div>
      <div style={{ position: "absolute", bottom: 12, ...side, background: c.primary, color: c.primaryText, padding: "10px 16px", borderRadius: 999, fontWeight: 700, fontSize: 13, border: `2px solid ${c.accent}`, boxShadow: style.launcherGlow ? `0 0 14px ${c.accent}` : "0 2px 10px rgba(0,0,0,.3)", ...heading }}>
        {style.launcherText}
      </div>
    </div>
  );
}
