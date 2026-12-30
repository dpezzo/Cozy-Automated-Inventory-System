import { useEffect, useMemo, useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { InfoBanner } from "../components/InfoBanner";
import { ConfirmTargetModal } from "./ConfirmTargetModal";
import { contrastRatio, PAIRS } from "./contrast";
import {
  chatApi,
  ChatApiError,
  CHAT_TARGETS,
  environmentOf,
  FONT_CHOICES,
  FONT_LABELS,
  targetLabel,
  type ChatStyle,
  type ChatTarget,
  type StyleResponse,
} from "./chatApi";
import { useChatOutlet, useChatTarget } from "./useChatTarget";
import { WidgetPreview } from "./WidgetPreview";

const COLOR_FIELDS: { key: keyof ChatStyle; label: string }[] = [
  { key: "primaryColor", label: "Header and launcher" },
  { key: "primaryText", label: "Header and launcher text" },
  { key: "accentColor", label: "Send button and highlights" },
  { key: "accentText", label: "Send button text" },
  { key: "panelBackground", label: "Chat window background" },
  { key: "panelText", label: "Chat window text" },
  { key: "userBubble", label: "Visitor bubble" },
  { key: "userBubbleText", label: "Visitor bubble text" },
  { key: "botBubble", label: "Assistant bubble" },
  { key: "botBubbleText", label: "Assistant bubble text" },
];

type Pending = { kind: "save" } | { kind: "reset" } | { kind: "copy"; from: ChatTarget } | null;

export default function ChatStylePage() {
  const target = useChatTarget();
  const { setDirty } = useChatOutlet();
  const live = environmentOf(target) === "live";
  const [loaded, setLoaded] = useState<StyleResponse | null>(null);
  const [style, setStyle] = useState<ChatStyle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [copyFrom, setCopyFrom] = useState<ChatTarget | "">("");

  async function load() {
    try {
      const r = await chatApi.style(target);
      setLoaded(r);
      setStyle(r.style);
      setDirty(false);
      setError(null);
    } catch (e) {
      setError(e instanceof ChatApiError ? e.message : "Could not load the look.");
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const changed = useMemo(() => !!style && !!loaded && JSON.stringify(style) !== JSON.stringify(loaded.style), [style, loaded]);
  useEffect(() => setDirty(changed), [changed, setDirty]);

  if (error && !style) return <ErrorBanner message={error} />;
  if (!style || !loaded) return <div>Loading...</div>;

  const label = targetLabel(target);
  const set = <K extends keyof ChatStyle>(key: K, value: ChatStyle[K]) => setStyle({ ...style, [key]: value });
  const pairs = PAIRS.map((p) => ({ ...p, ratio: contrastRatio(style[p.bg] as string, style[p.fg] as string) }));
  const failing = pairs.filter((p) => p.ratio !== null && p.ratio < 4.5);
  const incomplete = pairs.some((p) => p.ratio === null);
  const basicOk = style.assistantName.trim() && style.launcherText.trim() && style.greeting.trim();
  const canSave = changed && failing.length === 0 && !incomplete && !!basicOk;

  async function doSave(typed?: string) {
    await chatApi.saveStyle(target, style!, typed);
    setPending(null);
    setNotice(`Saved the look for ${label}.${live ? " Visitors see it the next time the page loads." : ""}`);
    await load();
  }

  return (
    <div>
      {error && <ErrorBanner message={error} />}
      {notice && <InfoBanner message={notice} />}
      <div className="grid" style={{ gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)", alignItems: "start" }}>
        <div>
          <div className="card">
            <h3>Colors</h3>
            <p style={{ marginTop: 0, color: "var(--muted)" }}>
              Each text color must be easy to read on the color behind it (4.5 to 1, the accessibility standard). The page will not save until every pair passes.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
              {COLOR_FIELDS.map((f) => (
                <label key={f.key} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span>{f.label}</span>
                  <span style={{ display: "flex", gap: 6 }}>
                    <input type="color" aria-label={`${f.label} picker`} value={/^#[0-9a-fA-F]{6}$/.test(style[f.key] as string) ? (style[f.key] as string) : "#000000"} onChange={(e) => set(f.key, e.target.value as never)} style={{ width: 44, padding: 2 }} />
                    <input type="text" aria-label={f.label} value={style[f.key] as string} onChange={(e) => set(f.key, e.target.value as never)} style={{ flex: 1 }} maxLength={7} />
                  </span>
                </label>
              ))}
            </div>
            <table style={{ marginTop: 14 }}>
              <thead><tr><th>Check</th><th style={{ width: 90 }}>Contrast</th><th style={{ width: 90 }}>Result</th></tr></thead>
              <tbody>
                {pairs.map((p) => (
                  <tr key={p.what}>
                    <td>{p.what}</td>
                    <td>{p.ratio === null ? "..." : `${p.ratio.toFixed(1)} to 1`}</td>
                    <td>{p.ratio === null ? "" : <span className={`pill ${p.ratio >= 4.5 ? "clean" : "blocked"}`}>{p.ratio >= 4.5 ? "OK" : "Too faint"}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card">
            <h3>Words and shape</h3>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Assistant name</span>
                <input type="text" value={style.assistantName} maxLength={40} onChange={(e) => set("assistantName", e.target.value)} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Header title (top bar of the chat)</span>
                <input type="text" value={style.headerTitle ?? ""} maxLength={60} placeholder={style.assistantName} onChange={(e) => set("headerTitle", e.target.value)} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Launcher button text</span>
                <input type="text" value={style.launcherText} maxLength={40} onChange={(e) => set("launcherText", e.target.value)} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, gridColumn: "1 / -1" }}>
                <span>Greeting (the first message visitors see; it is not sent to the AI). Type {"{name}"} where the assistant name should appear.</span>
                <input type="text" value={style.greeting} maxLength={300} onChange={(e) => set("greeting", e.target.value)} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, gridColumn: "1 / -1" }}>
                <span>Avatar picture address (optional: https://... or /api/chat/avatar/alpine.svg for the Alpine Dryers mark)</span>
                <input type="text" value={style.avatarUrl} maxLength={300} onChange={(e) => set("avatarUrl", e.target.value)} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Font</span>
                <select value={style.fontFamily} onChange={(e) => set("fontFamily", e.target.value as ChatStyle["fontFamily"])}>
                  {FONT_CHOICES.map((f) => <option key={f} value={f}>{FONT_LABELS[f]}</option>)}
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Heading font (title, buttons, launcher)</span>
                <select value={style.headingFontFamily} onChange={(e) => set("headingFontFamily", e.target.value as ChatStyle["headingFontFamily"])}>
                  <option value="same">Same as the text font</option>
                  {FONT_CHOICES.map((f) => <option key={f} value={f}>{FONT_LABELS[f]}</option>)}
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Tagline under the name</span>
                <input type="text" value={style.tagline} maxLength={80} onChange={(e) => set("tagline", e.target.value)} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Contact button shape</span>
                <select value={style.buttonShape} onChange={(e) => set("buttonShape", e.target.value as ChatStyle["buttonShape"])}>
                  <option value="pill">Small rounded pill</option>
                  <option value="square">Wide square button</option>
                </select>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input type="checkbox" checked={style.uppercaseHeadings} onChange={(e) => set("uppercaseHeadings", e.target.checked)} />
                <span>Headings and buttons in capitals</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input type="checkbox" checked={style.launcherGlow} onChange={(e) => set("launcherGlow", e.target.checked)} />
                <span>Wide glowing launcher with an accent-colored icon</span>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Button side of the screen</span>
                <select value={style.position} onChange={(e) => set("position", e.target.value as ChatStyle["position"])}>
                  <option value="right">Bottom right</option>
                  <option value="left">Bottom left</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span>Corner roundness ({style.cornerRadius}px)</span>
                <input type="range" min={0} max={24} value={style.cornerRadius} onChange={(e) => set("cornerRadius", Number(e.target.value))} />
              </label>
            </div>
          </div>

          <div className="card" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" className="primary" disabled={!canSave} onClick={() => (live ? setPending({ kind: "save" }) : void doSave().catch((e) => setError(e instanceof Error ? e.message : "Could not save.")))}>
              {live ? `Save look to ${label}` : `Save look for ${label}`}
            </button>
            <button type="button" disabled={!changed} onClick={() => { setStyle(loaded.style); setNotice(null); }}>Undo my edits</button>
            <button type="button" disabled={!loaded.customized} onClick={() => setPending({ kind: "reset" })}>Back to the {targetLabel(target).split(" ")[0]} default</button>
            <span style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center" }}>
              <select aria-label="Copy the look from" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value as ChatTarget | "")}>
                <option value="">Copy the look from...</option>
                {CHAT_TARGETS.filter((t) => t !== target).map((t) => <option key={t} value={t}>{targetLabel(t)}</option>)}
              </select>
              <button type="button" disabled={!copyFrom} onClick={() => copyFrom && setPending({ kind: "copy", from: copyFrom })}>Copy</button>
            </span>
            {!canSave && changed && (failing.length > 0 || incomplete) && (
              <span style={{ color: "var(--red)", flexBasis: "100%" }}>
                {incomplete ? "Finish typing the colors (a # and six letters or numbers)." : `Fix the faint text first: ${failing.map((f) => f.what.toLowerCase()).join("; ")}.`}
              </span>
            )}
          </div>
        </div>
        <div style={{ position: "sticky", top: 12 }}>
          <div className="card">
            <h3>Preview</h3>
            <p style={{ marginTop: 0, color: "var(--muted)" }}>A picture of the widget. It updates as you edit and nothing is saved until you press Save.</p>
            <WidgetPreview style={style} />
          </div>
        </div>
      </div>

      {pending?.kind === "save" && (
        <ConfirmTargetModal target={target} title={`Save the look to ${label}`} description={<>This changes how the chat looks to real visitors on this website the next time a page loads.</>} actionLabel={`Save look to ${label}`} onClose={() => setPending(null)} onConfirm={(typed) => doSave(typed)} />
      )}
      {pending?.kind === "reset" && (
        <ConfirmTargetModal target={target} title={`Reset the look on ${label}`} description={<>This puts every color, word and setting on this target back to the store default.</>} actionLabel={`Reset ${label}`} danger onClose={() => setPending(null)}
          onConfirm={async (typed) => { await chatApi.resetStyle(target, live ? typed : undefined); setPending(null); setNotice(`The look on ${label} is back to the default.`); await load(); }} />
      )}
      {pending?.kind === "copy" && (
        <ConfirmTargetModal target={target} title={`Copy the look of ${targetLabel(pending.from)} to ${label}`} description={<>This replaces the look on {label} with the one from {targetLabel(pending.from)}.</>} actionLabel={`Copy to ${label}`} danger onClose={() => setPending(null)}
          onConfirm={async (typed) => { await chatApi.copyStyle(target, pending.from, live ? typed : undefined); setPending(null); setCopyFrom(""); setNotice(`Copied the look of ${targetLabel(pending.from)} to ${label}.`); await load(); }} />
      )}
    </div>
  );
}
