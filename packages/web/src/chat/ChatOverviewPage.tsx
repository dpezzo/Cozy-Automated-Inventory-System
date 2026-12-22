import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ErrorBanner } from "../components/ErrorBanner";
import { chatApi, ChatApiError, targetLabel, type Overview } from "./chatApi";
import { useChatTarget } from "./useChatTarget";

const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;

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

  return (
    <div>
      <div className="card">
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>{targetLabel(target)}</h3>
          <span className={`pill ${data.enabled ? "clean" : "unchanged"}`}>{data.enabled ? "Chat is ON" : "Chat is OFF"}</span>
          <span className="pill unchanged">{data.hasPublished ? "Has published answers" : "No published answers yet"}</span>
          {data.hasDraft && <span className="pill warning">Has a saved draft</span>}
        </div>
        {!data.hasPublished && (
          <p style={{ color: "var(--muted)" }}>
            The bot cannot answer on this target until answers are published. Go to <Link to={`${base}/answers`}>Answers</Link>.
          </p>
        )}
        <p style={{ color: "var(--muted)", marginBottom: 0 }}>
          Chats are kept {data.retentionDays} days on this target. Numbers below are for the last 30 days and count only this target.
        </p>
      </div>

      <div className="grid cols-4" style={{ marginBottom: 14 }}>
        <div className="stat"><div className="value">{s.conversations}</div><div className="label">Conversations</div></div>
        <div className="stat"><div className="value">{s.messages}</div><div className="label">Messages</div></div>
        <div className="stat"><div className="value">{s.contactCount}</div><div className="label">Sent to the contact form</div></div>
        <div className="stat"><div className="value">{s.flaggedCount}</div><div className="label">Answers flagged as wrong</div></div>
      </div>

      <div className="card">
        <h3>AI spend</h3>
        <p style={{ marginTop: 0 }}>
          This target, last 30 days: <strong>{usd(s.costUsd)}</strong> ({s.inputTokens.toLocaleString()} tokens in, {s.outputTokens.toLocaleString()} out).
        </p>
        <p>
          All four targets this month: <strong>{usd(data.spendThisMonthUsd)}</strong> of the <strong>{usd(data.monthlyCapUsd)}</strong> monthly cap. When the cap is reached the bot stops answering until next month.
        </p>
        <div style={{ height: 10, background: "var(--panel-2)", borderRadius: 6, overflow: "hidden" }} aria-label={`${pctOfCap.toFixed(0)} percent of the monthly cap used`}>
          <div style={{ width: `${pctOfCap}%`, height: "100%", background: pctOfCap > 80 ? "var(--red)" : "var(--green)" }} />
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
      </div>
    </div>
  );
}
