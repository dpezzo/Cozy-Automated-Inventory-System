import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Flag, Search, Trash2 } from "lucide-react";
import { EditModal } from "../components/EditModal";
import { ErrorBanner } from "../components/ErrorBanner";
import { formatEastern } from "../lib/format";
import { ConfirmTargetModal } from "./ConfirmTargetModal";
import { chatApi, ChatApiError, targetLabel, pagePath, locationLabel, type ChatMessage, type ConversationSummary } from "./chatApi";
import { useChatTarget } from "./useChatTarget";

const PAGE = 50;
const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;

function ConversationModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const target = useChatTarget();
  const [data, setData] = useState<{ conversation: ConversationSummary; messages: ChatMessage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [flagging, setFlagging] = useState<ChatMessage | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await chatApi.conversation(target, id));
    } catch (e) {
      setError(e instanceof ChatApiError ? e.message : "Could not open this chat.");
    }
  }, [target, id]);
  useEffect(() => void load(), [load]);

  async function setFlag(m: ChatMessage, flagged: boolean, text?: string) {
    try {
      await chatApi.flag(target, m.id, flagged, text);
      setFlagging(null);
      setNote("");
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof ChatApiError ? e.message : "Could not change the flag.");
    }
  }

  return (
    <EditModal title="Chat transcript" onClose={onClose} width={760}>
      <div style={{ marginTop: 10 }}>
        {error && <ErrorBanner message={error} />}
        {!data && !error && <div>Loading...</div>}
        {data && (
          <>
            <p style={{ color: "var(--muted)", marginTop: 0 }}>
              {targetLabel(target)} · started {formatEastern(data.conversation.startedAt)} · {data.conversation.messageCount} messages · {usd(data.conversation.costUsd)}
              {pagePath(data.conversation.pageUrl) ? ` · page ${pagePath(data.conversation.pageUrl)}` : ""}
              {locationLabel(data.conversation) ? ` · from ${locationLabel(data.conversation)}` : ""}
              {data.conversation.visitorName ? ` · says their name is ${data.conversation.visitorName}` : ""}
              {data.conversation.visitor ? ` · visitor ${data.conversation.visitor}` : ""}
              {data.conversation.ip ? ` · IP ${data.conversation.ip}` : ""}
              {data.conversation.endedInContact ? " · sent to the contact form" : ""}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {data.messages.map((m) => (
                <div key={m.id} style={{ alignSelf: m.role === "user" ? "flex-end" : "flex-start", maxWidth: "88%" }}>
                  <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 2 }}>
                    {m.role === "user" ? "Visitor" : "Assistant"} · {formatEastern(m.createdAt)}
                    {m.feedback ? ` · visitor said: ${m.feedback}` : ""}
                  </div>
                  <div
                    style={{
                      whiteSpace: "pre-wrap",
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: m.flagged ? "2px solid var(--red)" : "1px solid var(--border)",
                      background: m.role === "user" ? "var(--panel-2)" : "var(--bg-raised)",
                    }}
                  >
                    {m.content}
                  </div>
                  {m.flagged && <div style={{ fontSize: 12, color: "var(--red)", marginTop: 2 }}>Flagged as wrong{m.flagNote ? `: ${m.flagNote}` : ""}</div>}
                  {m.role === "assistant" && (
                    <div style={{ marginTop: 4 }}>
                      {m.flagged ? (
                        <button type="button" onClick={() => void setFlag(m, false)} style={{ padding: "2px 8px", fontSize: 12 }}>Remove flag</button>
                      ) : (
                        <button type="button" onClick={() => { setFlagging(m); setNote(""); }} style={{ padding: "2px 8px", fontSize: 12 }}>
                          <Flag size={12} /> This answer is wrong
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 16 }}>
              <button type="button" className="danger-soft" onClick={() => setDeleting(true)}>
                <Trash2 size={14} /> Delete this chat
              </button>
              <button type="button" onClick={onClose}>Close</button>
            </div>
          </>
        )}
      </div>
      {flagging && (
        <EditModal title="Flag this answer as wrong" onClose={() => setFlagging(null)} width={480}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>What was wrong? (optional, helps when fixing the answers)</span>
              <input type="text" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} autoFocus />
            </label>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setFlagging(null)}>Cancel</button>
              <button type="button" className="primary" onClick={() => void setFlag(flagging, true, note)}>Flag it</button>
            </div>
          </div>
        </EditModal>
      )}
      {deleting && (
        <ConfirmTargetModal
          target={target}
          title="Delete this chat"
          description={<>This permanently deletes the chat and its messages from {targetLabel(target)}. It cannot be undone.</>}
          actionLabel={`Delete from ${targetLabel(target)}`}
          danger
          onClose={() => setDeleting(false)}
          onConfirm={async (typed) => {
            await chatApi.deleteConversation(target, id, typed);
            setDeleting(false);
            onChanged();
            onClose();
          }}
        />
      )}
    </EditModal>
  );
}

export default function ChatTranscriptsPage() {
  const target = useChatTarget();
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  // The Overview links here with ?flagged=1 so "Read the flagged chats" lands on exactly those chats.
  const [params] = useSearchParams();
  const [flagged, setFlagged] = useState(params.get("flagged") === "1");
  const [contact, setContact] = useState(params.get("contact") === "1");
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<ConversationSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await chatApi.conversations(target, { search: applied, flagged, contact, limit: PAGE, offset });
      setRows(r.rows);
      setTotal(r.total);
      setError(null);
    } catch (e) {
      setError(e instanceof ChatApiError ? e.message : "Could not load the chats.");
    }
  }, [target, applied, flagged, contact, offset]);
  useEffect(() => void load(), [load]);

  return (
    <div>
      <div className="filters">
        <form
          className="search-input"
          onSubmit={(e) => {
            e.preventDefault();
            setOffset(0);
            setApplied(search.trim());
          }}
        >
          <Search size={15} />
          <input type="text" placeholder="Search what visitors and the bot said" aria-label="Search chats" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 320 }} />
        </form>
        <button type="button" className="chat-chip" aria-pressed={flagged} onClick={() => { setOffset(0); setFlagged(!flagged); }}>
          <Flag size={13} aria-hidden /> Flagged as wrong
        </button>
        <button type="button" className="chat-chip" aria-pressed={contact} onClick={() => { setOffset(0); setContact(!contact); }}>
          Sent to the contact form
        </button>
        <span style={{ marginLeft: "auto", color: "var(--muted)" }} aria-live="polite">
          {total} {total === 1 ? "chat" : "chats"} on {targetLabel(target)}{flagged || contact ? " (filtered)" : ""}
        </span>
      </div>
      {error && <ErrorBanner message={error} />}
      {!rows && !error && <div>Loading...</div>}
      {rows && (
        <div className="card" style={{ padding: 0 }}>
          <div className="table-scroll">
            <table>
              <thead>
                <tr><th style={{ width: 170 }}>Last message</th><th>First question</th><th style={{ width: 150 }}>Page</th><th style={{ width: 150 }}>Location</th><th style={{ width: 70 }}>Messages</th><th style={{ width: 80 }}>Cost</th><th style={{ width: 180 }}>Flags</th></tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={7} style={{ color: "var(--muted)" }}>{flagged || contact || applied ? "No chats match these filters. Clear a filter to see more." : `No chats yet on ${targetLabel(target)}. They appear here as visitors use the chat.`}</td></tr>
                )}
                {rows.map((r) => (
                  <tr key={r.id} onClick={() => setOpenId(r.id)} style={{ cursor: "pointer" }}>
                    <td>{formatEastern(r.lastMessageAt)}</td>
                    <td>
                      <button type="button" onClick={() => setOpenId(r.id)} style={{ border: 0, background: "none", padding: 0, textAlign: "left", color: "var(--blue)", fontWeight: 500 }}>
                        {r.firstQuestion ?? "(no question)"}
                      </button>
                    </td>
                    <td style={{ wordBreak: "break-all" }}>
                      {pagePath(r.pageUrl) ? (
                        <a href={r.pageUrl ?? undefined} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={r.pageUrl ?? undefined}>{pagePath(r.pageUrl)}</a>
                      ) : (
                        <span style={{ color: "var(--muted)" }}>Not saved</span>
                      )}
                    </td>
                    <td title={locationLabel(r) ?? undefined}>
                      {locationLabel(r, "short") ?? <span style={{ color: "var(--muted)" }}>Unknown</span>}
                      {(r.visitorName || r.visitor || r.ip) && (
                        <div style={{ color: "var(--muted)", fontSize: 11 }}>
                          {r.visitorName ? <strong style={{ color: "var(--text)" }}>{r.visitorName}</strong> : null}
                          {r.visitorName && r.visitor ? " · " : ""}
                          {r.visitor ? `visitor ${r.visitor}` : ""}
                          {r.ip ? <div>IP {r.ip}</div> : null}
                        </div>
                      )}
                    </td>
                    <td>{r.messageCount}</td>
                    <td>{usd(r.costUsd)}</td>
                    <td>
                      {r.endedInContact && <span className="pill warning" style={{ marginRight: 4 }}>Contact form</span>}
                      {r.flaggedCount > 0 && <span className="pill blocked">{r.flaggedCount} flagged</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {total > PAGE && (
        <div className="toolbar">
          <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Newer</button>
          <span>{offset + 1} to {Math.min(offset + PAGE, total)} of {total}</span>
          <button type="button" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Older</button>
        </div>
      )}
      {openId && <ConversationModal id={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} />}
    </div>
  );
}
