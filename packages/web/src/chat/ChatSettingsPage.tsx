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
  const [capConfirm, setCapConfirm] = useState(false);

  async function load() {
    try {
      const [o, a] = await Promise.all([chatApi.overview(target), chatApi.audit(target)]);
      setData(o);
      setAudit(a.rows);
      setError(null);
    } catch (e) {
      setError(e instanceof ChatApiError ? e.message : "Could not load the settings.");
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

  return (
    <div>
      {error && <ErrorBanner message={error} />}
      {notice && <InfoBanner message={notice} />}

      <div className="card">
        <h3>Chat on or off</h3>
        <p style={{ marginTop: 0 }}>
          The chat is currently <strong>{data.enabled ? "ON" : "OFF"}</strong> for {label}. Switching it off is the kill switch: the website widget shows the contact-form message instead of an answer.
        </p>
        <button type="button" className={data.enabled ? "danger" : "primary"} onClick={() => setPending({ kind: "switch", enabled: !data.enabled })}>
          {data.enabled ? `Turn OFF ${label}` : `Turn ON ${label}`}
        </button>
      </div>

      <div className="card">
        <h3>How long chats are kept</h3>
        <p style={{ marginTop: 0 }}>
          Chats on {label} are deleted after <strong>{data.retentionDays} days</strong>. Live defaults to 90 days and test to 14.
        </p>
        <button type="button" onClick={() => { setRetentionText(String(data.retentionDays)); setRetentionOpen(true); }}>
          Change days kept
        </button>
      </div>

      <div className="card">
        <h3>Monthly AI spend cap (all four targets together)</h3>
        <p style={{ marginTop: 0 }}>
          Cap: <strong>${data.monthlyCapUsd}</strong>. Spent this month: <strong>${data.spendThisMonthUsd.toFixed(2)}</strong>. This is one number for the whole chatbot, not per target.
        </p>
        <button type="button" onClick={() => { setCapText(String(data.monthlyCapUsd)); setCapOpen(true); }}>
          Change monthly cap
        </button>
      </div>

      <div className="card">
        <h3>History of changes on {label}</h3>
        {audit.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>Nothing yet.</p>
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

      {pending?.kind === "switch" && (
        <ConfirmTargetModal
          target={target}
          title={pending.enabled ? `Turn ON the chat for ${label}` : `Turn OFF the chat for ${label}`}
          description={pending.enabled ? <>Visitors on this website will be able to chat and the AI account will be charged for every answer.</> : <>Visitors will no longer get answers on this website until it is turned back on.</>}
          actionLabel={pending.enabled ? `Turn ON ${label}` : `Turn OFF ${label}`}
          danger={!pending.enabled}
          onClose={() => setPending(null)}
          onConfirm={async (typed) => {
            await chatApi.saveSettings(target, { enabled: pending.enabled, confirmTarget: typed });
            setPending(null);
            setNotice(`Chat is now ${pending.enabled ? "ON" : "OFF"} for ${label}.`);
            await load();
          }}
        />
      )}
      {pending?.kind === "retention" && (
        <ConfirmTargetModal
          target={target}
          title={`Keep chats ${pending.days} days on ${label}`}
          description={<>Chats older than {pending.days} days on this target will be deleted by the nightly clean-up. Shortening this deletes older chats for good.</>}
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
              <input type="number" min={1} max={365} value={retentionText} onChange={(e) => setRetentionText(e.target.value)} />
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
        <EditModal title="Monthly AI spend cap" onClose={() => setCapOpen(false)} width={460}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>Dollars per month, all four targets together</span>
              <input type="number" min={1} step={1} value={capText} onChange={(e) => setCapText(e.target.value)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>To confirm, type <strong>MONTHLY CAP</strong></span>
              <input type="text" value={capConfirm ? "MONTHLY CAP" : ""} readOnly={false} onChange={(e) => setCapConfirm(e.target.value.trim().toUpperCase() === "MONTHLY CAP")} />
            </label>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setCapOpen(false)}>Cancel</button>
              <button
                type="button"
                className="primary"
                disabled={!(capNumber > 0) || !capConfirm}
                onClick={async () => {
                  try {
                    await chatApi.saveMonthlyCap(capNumber, "MONTHLY CAP");
                    setCapOpen(false);
                    setCapConfirm(false);
                    setNotice(`The monthly cap is now $${capNumber}.`);
                    await load();
                  } catch (e) {
                    setError(e instanceof ChatApiError ? e.message : "Could not change the cap.");
                  }
                }}
              >
                Save cap
              </button>
            </div>
          </div>
        </EditModal>
      )}
    </div>
  );
}
