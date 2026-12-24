import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2 } from "lucide-react";
import { ErrorBanner } from "../components/ErrorBanner";
import { chatApi, ChatApiError, targetLabel, type Overview } from "./chatApi";
import { useChatTarget } from "./useChatTarget";

const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;

interface Attention {
  key: string;
  level: "bad" | "warn" | "info";
  text: string;
  to: string;
  action: string;
}

/** The things that need a person, most urgent first. An empty list means nothing to do. */
function attentionItems(data: Overview, base: string, pctOfCap: number): Attention[] {
  const items: Attention[] = [];
  const s = data.last30Days;
  if (!data.enabled) {
    items.push({ key: "off", level: "warn", text: "The chat is turned off. Visitors see the contact-form message instead of an answer.", to: `${base}/settings`, action: "Open Controls" });
  }
  if (!data.hasPublished) {
    items.push({ key: "nopub", level: "bad", text: "No answers are published yet, so the bot cannot answer on this website.", to: `${base}/answers`, action: "Open Bot answers" });
  }
  if (data.hasDraft) {
    items.push({ key: "draft", level: "info", text: "A saved draft is waiting. The bot is not using it until it is published.", to: `${base}/answers`, action: "Review the draft" });
  }
  if (s.flaggedCount > 0) {
    items.push({
      key: "flagged",
      level: "bad",
      text: `${s.flaggedCount} answer${s.flaggedCount === 1 ? " was" : "s were"} flagged as wrong in the last 30 days.`,
      to: `${base}/transcripts?flagged=1`,
      action: "Read the flagged chats",
    });
  }
  if (pctOfCap >= 80) {
    items.push({ key: "cap", level: pctOfCap >= 100 ? "bad" : "warn", text: `${pctOfCap.toFixed(0)}% of this month's spending cap is used. At 100% the bot stops answering until next month.`, to: `${base}/settings`, action: "Open Controls" });
  }
  return items;
}

export default function ChatOverviewPage() {
  const target = useChatTarget();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    chatApi
      .overview(target)
      .then(setData)
      .catch((e) => setError(e instanceof ChatApiError ? e.message : "Could not load the overview."));
  }, [target]);

  if (error) return <ErrorBanner message={error} />;
  if (!data) return <div>Loading...</div>;
  const s = data.last30Days;
  const base = `/chatbot/${target}`;
  const pctOfCap = data.monthlyCapUsd > 0 ? Math.min(100, (data.spendThisMonthUsd / data.monthlyCapUsd) * 100) : 0;
  const attention = attentionItems(data, base, pctOfCap);

  return (
    <div>
      <div className="card">
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>{data.enabled ? `The chat is on for ${targetLabel(target)}` : `The chat is off for ${targetLabel(target)}`}</h3>
          <span className={`pill ${data.enabled ? "clean" : "unchanged"}`}>{data.enabled ? "On" : "Off"}</span>
          <span className={`pill ${data.hasPublished ? "clean" : "blocked"}`}>{data.hasPublished ? "Answers published" : "No answers published"}</span>
          {data.hasDraft && <span className="pill warning">Draft waiting</span>}
        </div>
      </div>

      <div className="card">
        <h3>Needs your attention</h3>
        {attention.length === 0 ? (
          <p style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--green)", margin: 0 }}>
            <CheckCircle2 size={18} aria-hidden /> Nothing needs attention right now.
          </p>
        ) : (
          <ul className="chat-attn">
            {attention.map((a) => (
              <li key={a.key} className={a.level === "info" ? "" : a.level === "bad" ? "bad" : "warn"}>
                <span className="grow">{a.text}</span>
                <Link to={a.to}>{a.action}</Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <h3 style={{ margin: "18px 0 8px" }}>Last 30 days on this website</h3>
      <div className="grid cols-4" style={{ marginBottom: 14 }}>
        <div className="stat"><div className="value">{s.conversations}</div><div className="label">Chats</div></div>
        <div className="stat"><div className="value">{s.messages}</div><div className="label">Messages</div></div>
        <div className="stat"><div className="value">{s.contactCount}</div><div className="label">Sent to the contact form</div></div>
        <div className="stat"><div className="value">{s.flaggedCount}</div><div className="label">Answers flagged as wrong</div></div>
      </div>

      <div className="card">
        <h3>AI spending</h3>
        <p style={{ marginTop: 0 }}>
          This website, last 30 days: <strong>{usd(s.costUsd)}</strong> ({s.inputTokens.toLocaleString()} tokens in, {s.outputTokens.toLocaleString()} out).
        </p>
        <p>
          All four chats together this month: <strong>{usd(data.spendThisMonthUsd)}</strong> of the <strong>{usd(data.monthlyCapUsd)}</strong> monthly cap. The cap is one shared number, changed under <Link to={`${base}/settings`}>Controls</Link>.
        </p>
        <div className="chat-meter" role="img" aria-label={`${pctOfCap.toFixed(0)} percent of the monthly cap used`}>
          <div style={{ width: `${pctOfCap}%`, background: pctOfCap > 80 ? "var(--red)" : "var(--green)" }} />
        </div>
      </div>

      <div className="card">
        <h3>Most asked questions</h3>
        {data.topQuestions.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No questions in the last 30 days.</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr><th>Question (lower case)</th><th style={{ width: 90 }}>Times asked</th></tr>
              </thead>
              <tbody>
                {data.topQuestions.map((q) => (
                  <tr key={q.question}>
                    <td>{q.question}</td>
                    <td>{q.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p style={{ color: "var(--muted)", marginBottom: 0, marginTop: 10 }}>Chats are kept {data.retentionDays} days on this website.</p>
      </div>
    </div>
  );
}
