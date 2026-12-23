import { useEffect, useRef, useState } from "react";
import { formatEastern } from "../lib/format";
import { chatApi, ChatApiError, environmentOf, targetLabel, type ChatTarget, type TestChatReply } from "./chatApi";

interface Turn {
  role: "user" | "assistant";
  content: string;
  meta?: { source: "draft" | "published"; savedAt: string; costUsd: number | null | undefined; contact: boolean; shortcut: boolean };
}

const MAX_SENT = 15;
// The server refuses any message over 1,000 characters, and the bot's own earlier replies often are longer, so trim them
// the same way the website widget does before sending the conversation back.
const MAX_CHARS = 1000;

/**
 * The test box on the Answers screen: ask the bot a question using the saved draft (or the published answers)
 * before anything is published. Nothing typed here is saved as a transcript. The bot's locked rules still apply.
 */
export function TestChatCard({ target, draftSavedAt, publishedAt, dirty }: { target: ChatTarget; draftSavedAt: string | null; publishedAt: string | null; dirty: boolean }) {
  const [source, setSource] = useState<"draft" | "published">(draftSavedAt ? "draft" : "published");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [spent, setSpent] = useState(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const label = targetLabel(target);
  const isLive = environmentOf(target) === "live";
  const canTest = source === "draft" ? !!draftSavedAt : !!publishedAt;

  // The first time a draft appears it becomes the default; later saves do not reset a choice or the conversation.
  const hadDraft = useRef(!!draftSavedAt);
  useEffect(() => {
    if (draftSavedAt && !hadDraft.current) setSource("draft");
    hadDraft.current = !!draftSavedAt;
  }, [draftSavedAt]);
  useEffect(() => {
    if (source === "draft" && !draftSavedAt && publishedAt) setSource("published");
  }, [source, draftSavedAt, publishedAt]);
  // The braces matter: an effect must return nothing or a cleanup function, and some browsers return a value
  // from scrollIntoView, which makes React throw on the next run and blank the whole page.
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [turns, busy]);

  function chooseSource(next: "draft" | "published") {
    setSource(next);
    setTurns([]);
    setError(null);
  }

  async function send() {
    const question = text.trim();
    if (!question || busy || !canTest) return;
    setError(null);
    const next: Turn[] = [...turns, { role: "user", content: question }];
    setTurns(next);
    setText("");
    setBusy(true);
    try {
      // Send the most recent turns, starting on a question, so the bot has the thread without an oversized request.
      let sent = next.slice(-MAX_SENT);
      while (sent.length > 1 && sent[0]!.role !== "user") sent = sent.slice(1);
      const reply: TestChatReply = await chatApi.testChat(target, source, sent.map(({ role, content }) => ({ role, content: content.slice(0, MAX_CHARS) })));
      setSpent((n) => n + (reply.costUsd ?? 0));
      setTurns([...next, { role: "assistant", content: reply.reply, meta: { source: reply.tested.source, savedAt: reply.tested.savedAt, costUsd: reply.costUsd, contact: reply.suggestContact, shortcut: !!reply.shortcut } }]);
    } catch (err) {
      setError(err instanceof ChatApiError ? err.message : "The test could not be run.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" data-testid="test-chat-card">
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Try the bot</h3>
        <span className="pill" style={{ background: "#1d4ed8", color: "#fff" }}>TEST BOX · {label}</span>
        <span style={{ color: "var(--muted)" }}>Nothing here is saved or shown to shoppers.</span>
      </div>

      <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", margin: "10px 0" }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="radio" name={`test-source-${target}`} checked={source === "draft"} disabled={!draftSavedAt} onChange={() => chooseSource("draft")} />
          Saved draft{draftSavedAt ? ` (${formatEastern(draftSavedAt)})` : " (none saved)"}
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="radio" name={`test-source-${target}`} checked={source === "published"} disabled={!publishedAt} onChange={() => chooseSource("published")} />
          Published answers{publishedAt ? ` (${formatEastern(publishedAt)})` : " (none yet)"}
        </label>
        {turns.length > 0 && (
          <button type="button" onClick={() => { setTurns([]); setError(null); }}>
            Start over
          </button>
        )}
      </div>

      {dirty && source === "draft" && <p style={{ margin: "0 0 8px", color: "var(--amber)" }}>You have edits that are not saved. The test box uses the saved draft, so press Save draft first to try them.</p>}
      {isLive && <p style={{ margin: "0 0 8px", color: "var(--muted)" }}>This is the live set of answers. Trying it here does not publish anything.</p>}

      <div role="log" aria-live="polite" aria-label="Test conversation" style={{ border: "1px solid var(--line, #d0d0d0)", borderRadius: 8, padding: 10, minHeight: 90, maxHeight: 340, overflowY: "auto", background: "var(--panel-2)" }}>
        {turns.length === 0 && <div style={{ color: "var(--muted)" }}>{canTest ? "Ask a question a shopper might ask." : "Save a draft or publish answers first, then try them here."}</div>}
        {turns.map((t, i) => (
          <div key={i} style={{ display: "flex", justifyContent: t.role === "user" ? "flex-end" : "flex-start", marginBottom: 8 }}>
            <div style={{ maxWidth: "80%", padding: "8px 11px", borderRadius: 10, whiteSpace: "pre-wrap", background: t.role === "user" ? "#1d4ed8" : "var(--panel)", color: t.role === "user" ? "#fff" : "inherit", border: t.role === "user" ? "none" : "1px solid var(--line, #d0d0d0)" }}>
              {t.content}
              {t.meta && (
                <div style={{ marginTop: 6, fontSize: 12, color: "var(--muted)" }}>
                  {t.meta.shortcut ? "Fixed airflow answer (no AI call)" : `From the ${t.meta.source === "draft" ? "draft" : "published answers"} saved ${formatEastern(t.meta.savedAt)}`}
                  {t.meta.contact ? " · would show the contact-form button" : ""}
                  {typeof t.meta.costUsd === "number" && t.meta.costUsd > 0 ? ` · about $${t.meta.costUsd.toFixed(4)}` : ""}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && <div style={{ color: "var(--muted)" }}>Thinking...</div>}
        <div ref={endRef} />
      </div>

      {error && (
        <p role="alert" style={{ color: "var(--red)", margin: "8px 0 0" }}>
          {error}
        </p>
      )}

      <form
        style={{ display: "flex", gap: 8, marginTop: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input type="text" aria-label="Test question" placeholder="Type a shopper question" value={text} maxLength={1000} disabled={!canTest} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />
        <button type="submit" className="primary" disabled={!canTest || busy || !text.trim()}>
          Send
        </button>
      </form>
      {spent > 0 && <p style={{ margin: "8px 0 0", color: "var(--muted)", fontSize: 12 }}>Spent in this box since you opened the page: about ${spent.toFixed(4)}. Test chats are not saved, so they do not appear in the transcript totals.</p>}
    </div>
  );
}
