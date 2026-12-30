import { useEffect, useState } from "react";
import { EditModal } from "../components/EditModal";
import { ErrorBanner } from "../components/ErrorBanner";
import { InfoBanner } from "../components/InfoBanner";
import { formatEastern } from "../lib/format";
import { ConfirmTargetModal } from "./ConfirmTargetModal";
import { chatApi, ChatApiError, targetLabel, type AuditRow, type Overview } from "./chatApi";
import { useChatTarget } from "./useChatTarget";

type Pending = { kind: "switch"; enabled: boolean } | { kind: "retention"; days: number } | null;

export default function ChatSettingsPage() {
  const target = useChatTarget();
  const [data, setData] = useState<Overview | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [retentionOpen, setRetentionOpen] = useState(false);
  const [retentionText, setRetentionText] = useState("");
  const [capOpen, setCapOpen] = useState(false);
  const [capText, setCapText] = useState("");
  const [capTyped, setCapTyped] = useState("");
  const [bufferText, setBufferText] = useState("");
  const [emailsText, setEmailsText] = useState("");

  async function load() {
    try {
      const [o, a] = await Promise.all([chatApi.overview(target), chatApi.audit(target)]);
      setData(o);
      setAudit(a.rows);
      setError(null);
    } catch (e) {
      setError(e instanceof ChatApiError ? e.message : "Could not load the controls.");
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  if (error && !data) return <ErrorBanner message={error} />;
  if (!data) return <div>Loading...</div>;
  const label = targetLabel(target);
  const capNumber = Number(capText);
  const capConfirmed = capTyped.trim().toUpperCase() === "MONTHLY CAP";
  const pctOfCap = data.monthlyCapUsd > 0 ? Math.min(100, (data.spendThisMonthUsd / data.monthlyCapUsd) * 100) : 0;

  return (
    <div>
      {error && <ErrorBanner message={error} />}
      {notice && <InfoBanner message={notice} />}

      <div className="card">
        <h3>Chat on or off</h3>
        <p style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 0 }}>
          <span className={`pill ${data.enabled ? "clean" : "blocked"}`}>{data.enabled ? "On" : "Off"}</span>
          {data.enabled
            ? `Visitors on the ${label} website can chat. Each answer is charged to the AI account.`
            : `Visitors on the ${label} website see the contact-form message instead of an answer.`}
        </p>
        <button type="button" className={data.enabled ? "danger" : "primary"} onClick={() => setPending({ kind: "switch", enabled: !data.enabled })}>
          {data.enabled ? `Turn off the chat for ${label}` : `Turn on the chat for ${label}`}
        </button>
        {data.enabled && <p style={{ color: "var(--muted)", marginBottom: 0 }}>This is the emergency switch: turn it off if the bot says something it should not.</p>}
      </div>

      <div className="card">
        <h3>How long chats are kept</h3>
        <p style={{ marginTop: 0 }}>
          Chats on {label} are deleted after <strong>{data.retentionDays} days</strong>. The usual setting is 90 days for live and 14 for test.
        </p>
        <button type="button" onClick={() => { setRetentionText(String(data.retentionDays)); setRetentionOpen(true); }}>
          Change how long chats are kept
        </button>
      </div>

      <div className="card">
        <h3>Monthly spending cap</h3>
        <p style={{ marginTop: 0 }}>
          <strong>${data.spendThisMonthUsd.toFixed(2)}</strong> spent this month of the <strong>${data.monthlyCapUsd}</strong> cap. Reaching the cap sends an email and the bot keeps answering. It stops only at <strong>${data.monthlyCapUsd + data.capBufferUsd}</strong> (the cap plus ${data.capBufferUsd} of extra room), and emails again, until next month.
        </p>
        <p style={{ color: "var(--muted)", marginTop: 0 }}>Emails go to: {data.alertEmails.join(", ")}.</p>
        <div className="chat-meter" role="img" aria-label={`${pctOfCap.toFixed(0)} percent of the monthly cap used`} style={{ marginBottom: 10 }}>
          <div style={{ width: `${pctOfCap}%`, background: pctOfCap > 80 ? "var(--red)" : "var(--green)" }} />
        </div>
        <p style={{ color: "var(--muted)" }}>This is one number for all four chats (both websites, live and test), not one per website.</p>
        <button type="button" onClick={() => { setCapText(String(data.monthlyCapUsd)); setBufferText(String(data.capBufferUsd)); setEmailsText(data.alertEmails.join(", ")); setCapTyped(""); setCapOpen(true); }}>
          Change the cap, extra room and alert emails
        </button>
      </div>

      <details className="card chat-section">
        <summary>
          <h3>Change history for {label}</h3>
          <span className="chat-section-hint">{audit.length === 0 ? "nothing yet" : `${audit.length} entries`}</span>
        </summary>
        <div className="chat-section-body">
          {audit.length === 0 ? (
            <p style={{ color: "var(--muted)", margin: 0 }}>Nothing has been changed on this website yet.</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
                <tbody>
                  {audit.map((r) => (
                    <tr key={r.id}>
                      <td>{formatEastern(r.createdAt)}</td>
                      <td>{r.actor}</td>
                      <td>{r.action}</td>
                      <td>{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </details>

      {pending?.kind === "switch" && (
        <ConfirmTargetModal
          target={target}
          title={pending.enabled ? `Turn on the chat for ${label}` : `Turn off the chat for ${label}`}
          description={pending.enabled ? <>Visitors on this website will be able to chat and the AI account will be charged for every answer.</> : <>Visitors will no longer get answers on this website until it is turned back on.</>}
          actionLabel={pending.enabled ? `Turn on ${label}` : `Turn off ${label}`}
          danger={!pending.enabled}
          onClose={() => setPending(null)}
          onConfirm={async (typed) => {
            await chatApi.saveSettings(target, { enabled: pending.enabled, confirmTarget: typed });
            setPending(null);
            setNotice(`The chat is now ${pending.enabled ? "on" : "off"} for ${label}.`);
            await load();
          }}
        />
      )}
      {pending?.kind === "retention" && (
        <ConfirmTargetModal
          target={target}
          title={`Keep chats ${pending.days} days on ${label}`}
          description={<>Chats older than {pending.days} days on this website will be deleted by the nightly clean-up. Shortening this deletes older chats for good.</>}
          actionLabel={`Keep ${pending.days} days on ${label}`}
          danger
          onClose={() => setPending(null)}
          onConfirm={async (typed) => {
            await chatApi.saveSettings(target, { retentionDays: pending.days, confirmTarget: typed });
            setPending(null);
            setNotice(`Chats on ${label} are now kept ${pending.days} days.`);
            await load();
          }}
        />
      )}

      {retentionOpen && (
        <EditModal title={`Days chats are kept on ${label}`} onClose={() => setRetentionOpen(false)} width={460}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>Days (1 to 365)</span>
              <input type="number" min={1} max={365} value={retentionText} onChange={(e) => setRetentionText(e.target.value)} autoFocus />
            </label>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setRetentionOpen(false)}>Cancel</button>
              <button
                type="button"
                className="primary"
                disabled={!Number.isInteger(Number(retentionText)) || Number(retentionText) < 1 || Number(retentionText) > 365 || Number(retentionText) === data.retentionDays}
                onClick={() => { setRetentionOpen(false); setPending({ kind: "retention", days: Number(retentionText) }); }}
              >
                Next
              </button>
            </div>
          </div>
        </EditModal>
      )}

      {capOpen && (
        <EditModal title="Monthly spending cap" onClose={() => setCapOpen(false)} width={460}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>Dollars per month, all four chats together</span>
              <input type="number" min={1} step={1} value={capText} onChange={(e) => setCapText(e.target.value)} autoFocus />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>Extra room past the cap before the bots stop (dollars)</span>
              <input type="number" min={0} step={1} value={bufferText} onChange={(e) => setBufferText(e.target.value)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>Email these people at the cap and at the stop (separate with commas)</span>
              <input type="text" value={emailsText} onChange={(e) => setEmailsText(e.target.value)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>To confirm, type <strong>MONTHLY CAP</strong></span>
              <input type="text" value={capTyped} onChange={(e) => setCapTyped(e.target.value)} aria-label="Type MONTHLY CAP to confirm" />
            </label>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setCapOpen(false)}>Cancel</button>
              <button
                type="button"
                className="primary"
                disabled={!(capNumber > 0) || !(Number(bufferText) >= 0 && bufferText.trim() !== "") || !emailsText.trim() || !capConfirmed}
                onClick={async () => {
                  try {
                    await chatApi.saveMonthlyCap(capNumber, "MONTHLY CAP", Number(bufferText), emailsText.split(/[\s,;]+/).filter(Boolean));
                    setCapOpen(false);
                    setCapTyped("");
                    setNotice(`The monthly cap is now $${capNumber} with $${Number(bufferText)} of extra room.`);
                    await load();
                  } catch (e) {
                    setError(e instanceof ChatApiError ? e.message : "Could not change the cap.");
                  }
                }}
              >
                Save the cap
              </button>
            </div>
          </div>
        </EditModal>
      )}
    </div>
  );
}
