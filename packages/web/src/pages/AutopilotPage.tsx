import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Inbox } from "lucide-react";
import { api, type AutopilotSettings, type AutopilotBrakeLimits, type AutopilotMode } from "../api";
import { useAuth } from "../AuthContext";
import { InstructionsCard } from "../components/InstructionsCard";
import { EditModal } from "../components/EditModal";
import { ErrorBanner } from "../components/ErrorBanner";
import { friendlyError } from "../lib/errors";
import { formatEastern } from "../lib/format";

const OUTCOME_LABEL: Record<string, string> = {
  REVIEWED: "Reviewed",
  HELD: "Would have been held",
  DUPLICATE: "Already processed",
  REJECTED: "Rejected",
  IGNORED: "Ignored",
  FAILED: "Failed",
};

interface ModeInfo {
  /** Shown next to the radio button. */
  label: string;
  /** Extra words after the label on the radio button. */
  description: string;
  dialogTitle: string;
  /** Lead-in sentence above the bullet list in the confirmation window. */
  intro: string;
  effects: string[];
  /** A line under the list; gets the mode being left. */
  note: (from: AutopilotMode) => string | null;
  confirmLabel: string;
  /** Cancel button text while this mode is the current one. */
  keepLabel: string;
  /** Confirm button color: red ("danger") for modes that stop work or, later, act on their own; green ("go") for switching on a safe mode. */
  tone: "danger" | "go";
  savedMessage: string;
}

/**
 * One entry per Autopilot mode, in the order shown. Changing to ANY mode opens a confirmation window built from its entry.
 * Typed as a Record over every mode, so a new mode (such as full automation) cannot be added without writing its own
 * confirmation text here; it would not compile.
 */
const MODES: Record<AutopilotMode, ModeInfo> = {
  off: {
    label: "Off",
    description: "",
    dialogTitle: "Turn Autopilot off?",
    intro: "While Autopilot is off:",
    effects: ["Vendor emails are not read, so no file is checked or reported.", "Scheduled downloads (such as K&H) do not run."],
    note: () => "Turning it back on picks up the emails that arrived in the meantime.",
    confirmLabel: "Turn Autopilot off",
    keepLabel: "Keep Autopilot off",
    tone: "danger",
    savedMessage: "Autopilot is off.",
  },
  review: {
    label: "Review only",
    description: "reads the mailbox, runs scheduled downloads and reports; sends nothing to Miva",
    dialogTitle: "Switch Autopilot to Review only?",
    intro: "In Review only mode:",
    effects: [
      "Vendor emails sent to the inventory mailbox are read and checked against Miva.",
      "Scheduled downloads (such as K&H) run each morning.",
      "Reports are emailed to the admins.",
      "Nothing is sent to Miva.",
    ],
    note: (from) => (from === "off" ? "Emails that arrived while Autopilot was off are picked up on the next check." : null),
    confirmLabel: "Switch to Review only",
    keepLabel: "Keep Review only",
    tone: "go",
    savedMessage: "Autopilot is reviewing and reporting only.",
  },
};
const MODE_KEYS = Object.keys(MODES) as AutopilotMode[];
/** Fixed colors (not the theme's red and green, which turn pale in dark mode) so white text stays readable in both themes. */
const CONFIRM_BUTTON_STYLE: Record<ModeInfo["tone"], { background: string; borderColor: string; color: string }> = {
  danger: { background: "#b3261e", borderColor: "#b3261e", color: "#fff" },
  go: { background: "#15803d", borderColor: "#15803d", color: "#fff" },
};

export default function AutopilotPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [settings, setSettings] = useState<AutopilotSettings | null>(null);
  const [senderDrafts, setSenderDrafts] = useState<Record<string, string>>({});
  const [holdDraft, setHoldDraft] = useState("");
  const [timeDraft, setTimeDraft] = useState("");
  const [brakeDraft, setBrakeDraft] = useState<Record<keyof AutopilotBrakeLimits, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pendingMode, setPendingMode] = useState<AutopilotMode | null>(null);

  function adopt(next: AutopilotSettings) {
    setSettings(next);
    setSenderDrafts(Object.fromEntries(next.vendors.map((v) => [v.vendorKey, v.approvedSenders.join(", ")])));
    setHoldDraft(String(next.holdMinutes));
    setTimeDraft(next.downloadTime);
    setBrakeDraft({
      minRowRatio: String(Math.round(next.brakeLimits.minRowRatio * 100)),
      maxChangedPercent: String(next.brakeLimits.maxChangedPercent),
      maxNlaProposals: String(next.brakeLimits.maxNlaProposals),
      maxMissingOrBlockedPercent: String(next.brakeLimits.maxMissingOrBlockedPercent),
    });
  }

  useEffect(() => {
    api
      .getAutopilot()
      .then(adopt)
      .catch((err) => setError(friendlyError(err, "Failed to load the autopilot settings.")));
  }, []);

  async function save(patch: Parameters<typeof api.setAutopilot>[0], message: string) {
    setSaving(true);
    setError(null);
    setSaved(null);
    try {
      adopt(await api.setAutopilot(patch));
      setSaved(message);
    } catch (err) {
      console.error(err);
      setError(friendlyError(err, "Failed to save the autopilot settings."));
    } finally {
      setSaving(false);
    }
  }

  function saveBrake() {
    if (!brakeDraft) return;
    void save(
      {
        brakeLimits: {
          minRowRatio: Number(brakeDraft.minRowRatio) / 100,
          maxChangedPercent: Number(brakeDraft.maxChangedPercent),
          maxNlaProposals: Number(brakeDraft.maxNlaProposals),
          maxMissingOrBlockedPercent: Number(brakeDraft.maxMissingOrBlockedPercent),
        },
      },
      "Safety brake limits saved.",
    );
  }

  const disabled = !isAdmin || settings === null || saving;

  // The checker runs every 2 minutes whenever the server is up, so 10 quiet minutes while Autopilot is on means it is stuck.
  const STALLED_AFTER_MS = 10 * 60 * 1000;
  const lastTick = settings ? settings.poller.lastTickAt ?? settings.poller.startedAt : null;
  const stalled =
    settings !== null &&
    settings.featureEnabled &&
    settings.mode === "review" &&
    settings.poller.mailboxConfigured &&
    lastTick !== null &&
    Date.now() - Date.parse(lastTick) > STALLED_AFTER_MS;

  function confirmMode() {
    if (!pendingMode) return;
    const target = pendingMode;
    setPendingMode(null);
    void save({ mode: target }, MODES[target].savedMessage);
  }

  return (
    <div>
      <div className="page-header">
        <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Inbox size={24} strokeWidth={2.25} /> Autopilot
        </h2>
        <InstructionsCard
          pageKey="autopilot"
          description="Approved people can email a vendor file to the inventory mailbox. In review-only mode the hub reads it, compares it to Miva, and emails the admins what it would have done. It never sends anything to Miva."
        />
        <Link to="/settings" className="page-header-link">← Back to settings</Link>
        {settings && (
          <a
            href="#recent-emails"
            className="page-header-link"
            onClick={(e) => {
              e.preventDefault();
              const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              document.getElementById("recent-emails")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
            }}
          >
            Jump to recent emails and downloads ↓
          </a>
        )}
      </div>
      {error && <ErrorBanner message={error} />}
      {!isAdmin && <p style={{ fontSize: 13, color: "var(--muted)" }}>Only an admin can change these settings.</p>}
      {settings && !settings.featureEnabled && (
        <div className="card">
          Autopilot is turned off for everyone. Turn on <strong>Email autopilot</strong> in <Link to="/settings/features">Settings &gt; Features</Link> first.
        </div>
      )}

      {settings && settings.featureEnabled && settings.mode === "off" && (
        <div
          role="alert"
          className="card"
          style={{ borderColor: "var(--red)", background: "var(--red-soft)", color: "var(--red)", fontWeight: 600 }}
        >
          Autopilot is OFF. Vendor emails are not being read and scheduled downloads are not running. Choose "Review only" under Mode to turn it back on.
        </div>
      )}

      {stalled && settings && (
        <div
          role="alert"
          className="card"
          style={{ borderColor: "var(--red)", background: "var(--red-soft)", color: "var(--red)", fontWeight: 600 }}
        >
          Autopilot is on, but the mailbox checker has not run since {formatEastern(settings.poller.lastTickAt ?? settings.poller.startedAt)} (more than 10 minutes ago). It may be stuck. Restarting the hub on Railway usually clears it.
        </div>
      )}

      {settings && (
        <>
          <div className="card">
            <h3>Mode</h3>
            {MODE_KEYS.map((key) => (
              <label key={key} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  type="radio"
                  name="autopilot-mode"
                  checked={settings.mode === key}
                  disabled={disabled}
                  onChange={() => setPendingMode(key)}
                />
                {MODES[key].label}
                {MODES[key].description ? ` (${MODES[key].description})` : ""}
              </label>
            ))}
            <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 8 }}>
              Mailbox: {settings.poller.mailboxConfigured ? "connected settings found" : "not set up on this server (AUTOPILOT_IMAP_USER / AUTOPILOT_IMAP_PASSWORD missing)"}.{" "}
              {settings.poller.lastPollAt ? `Last check: ${formatEastern(settings.poller.lastPollAt)}${settings.poller.lastError ? `, with an error: ${settings.poller.lastError}` : ""}.` : "Not checked yet since the server started."}
            </p>
            {settings.poller.reportsPausedAt && (
              <p role="alert" style={{ fontSize: 13, color: "var(--red, #c0392b)" }}>
                Report emails are paused: more than 12 went out in one hour (since {formatEastern(settings.poller.reportsPausedAt)}). That usually means a mail loop. Check the mailbox; reports start again on their own once the hour clears.
              </p>
            )}
            {saved && <p style={{ fontSize: 13, color: "var(--green)" }}>{saved}</p>}
          </div>

          <div className="card">
            <h3>Vendors</h3>
            <p style={{ fontSize: 13, color: "var(--muted)" }}>
              Turn autopilot on per vendor, and list the addresses allowed to send that vendor's files, separated by commas.
            </p>
            {settings.vendors.map((v) => (
              <div key={v.vendorKey} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
                <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={v.enabled}
                    disabled={disabled}
                    onChange={(e) =>
                      void save({ vendors: { [v.vendorKey]: { enabled: e.target.checked } } }, `${v.vendorLabel} autopilot ${e.target.checked ? "on" : "off"}.`)
                    }
                  />
                  <strong>{v.vendorLabel}</strong>
                </label>
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <input
                    type="text"
                    aria-label={`Approved senders for ${v.vendorLabel}`}
                    value={senderDrafts[v.vendorKey] ?? ""}
                    disabled={disabled}
                    onChange={(e) => setSenderDrafts({ ...senderDrafts, [v.vendorKey]: e.target.value })}
                    style={{ flex: 1 }}
                  />
                  <button
                    disabled={disabled || senderDrafts[v.vendorKey] === v.approvedSenders.join(", ")}
                    onClick={() => void save({ vendors: { [v.vendorKey]: { approvedSenders: senderDrafts[v.vendorKey] ?? "" } } }, `${v.vendorLabel} approved senders saved.`)}
                  >
                    Save senders
                  </button>
                </div>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                  Separate with commas. Type a single address (cale@delutti.com) or a whole domain (@olliix.com, or *@olliix.com) to accept any address at that domain.
                </div>
              </div>
            ))}
          </div>

          <div className="card">
            <h3>Scheduled downloads</h3>
            <p style={{ fontSize: 13, color: "var(--muted)" }}>
              For vendors with a download link, the hub can fetch the file once a day, then review and report it like an emailed one. An unchanged file is skipped. Autopilot must be in review mode.
            </p>
            {settings.vendors.filter((v) => v.hasDownloadLink).length === 0 ? (
              <p style={{ fontSize: 13 }}>
                No vendor has a download link yet. Add one in <Link to="/settings/vendors">Manage Vendors</Link>.
              </p>
            ) : (
              settings.vendors
                .filter((v) => v.hasDownloadLink)
                .map((v) => (
                  <label key={v.vendorKey} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={v.downloadScheduled}
                      disabled={disabled}
                      onChange={(e) =>
                        void save(
                          { vendors: { [v.vendorKey]: { downloadScheduled: e.target.checked } } },
                          `${v.vendorLabel} scheduled download ${e.target.checked ? "on" : "off"}.`,
                        )
                      }
                    />
                    <strong>{v.vendorLabel}</strong>
                  </label>
                ))
            )}
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
              <label htmlFor="autopilot-download-time">Daily at</label>
              <input id="autopilot-download-time" type="time" value={timeDraft} disabled={disabled} onChange={(e) => setTimeDraft(e.target.value)} />
              <span>Eastern</span>
              <button
                disabled={disabled || !timeDraft || timeDraft === settings.downloadTime}
                onClick={() => void save({ downloadTime: timeDraft }, "Download time saved.")}
              >
                Save time
              </button>
            </div>
            <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 8 }}>
              Runs once a day per vendor. If you turn a vendor on after today's time has passed, its download starts within a couple of minutes.
            </p>
          </div>

          <div className="card">
            <h3>Hold time</h3>
            <p style={{ fontSize: 13, color: "var(--muted)" }}>
              How many minutes a held run waits before a later stage may act on it. Review-only mode never pushes, so this does not change anything yet.
            </p>
            <input type="number" min={1} max={1440} value={holdDraft} disabled={disabled} onChange={(e) => setHoldDraft(e.target.value)} style={{ width: 90 }} /> minutes{" "}
            <button disabled={disabled || holdDraft === String(settings.holdMinutes)} onClick={() => void save({ holdMinutes: Number(holdDraft) }, "Hold time saved.")}>
              Save
            </button>
          </div>

          <div className="card">
            <h3>Safety brake</h3>
            <p style={{ fontSize: 13, color: "var(--muted)" }}>
              A run is flagged "would have been held" when it crosses any limit. Percentages are of the products we carry, not the vendor's whole file.
            </p>
            {brakeDraft && (
              <div style={{ display: "grid", gap: 8, maxWidth: 520 }}>
                {(
                  [
                    ["minRowRatio", "File must have at least this % of the previous file's rows"],
                    ["maxChangedPercent", "Hold if more than this % of carried products would change"],
                    ["maxNlaProposals", "Hold if more than this many products would go No Longer Available"],
                    ["maxMissingOrBlockedPercent", "Hold if more than this % of carried products are missing or blocked"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                    <span>{label}</span>
                    <input
                      type="number"
                      min={0}
                      value={brakeDraft[key]}
                      disabled={disabled}
                      onChange={(e) => setBrakeDraft({ ...brakeDraft, [key]: e.target.value })}
                      style={{ width: 90 }}
                    />
                  </label>
                ))}
                <div>
                  <button disabled={disabled} onClick={saveBrake}>
                    Save limits
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="card" id="recent-emails">
            <h3>Recent emails and downloads</h3>
            {settings.recent.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--muted)" }}>Nothing handled yet.</p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>From</th>
                      <th>Subject</th>
                      <th>Result</th>
                      <th>Why / run</th>
                    </tr>
                  </thead>
                  <tbody>
                    {settings.recent.map((m) => (
                      <tr key={m.id}>
                        <td>{formatEastern(m.createdAt)}</td>
                        <td>{m.sender ?? (m.messageId.startsWith("download:") ? "Scheduled download" : "")}</td>
                        <td>{m.subject ?? ""}</td>
                        <td>{OUTCOME_LABEL[m.outcome] ?? m.outcome}</td>
                        <td>
                          {m.runId ? <Link to={`/runs/${m.runId}`}>Open run</Link> : typeof m.details.reason === "string" ? m.details.reason : typeof m.details.error === "string" ? m.details.error : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
      {pendingMode && settings && (
        <EditModal title={MODES[pendingMode].dialogTitle} onClose={() => setPendingMode(null)} width={520}>
          <p>{MODES[pendingMode].intro}</p>
          <ul style={{ marginTop: 0 }}>
            {MODES[pendingMode].effects.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p style={{ fontSize: 13, color: "var(--muted)" }}>
            {MODES[pendingMode].note(settings.mode) ? `${MODES[pendingMode].note(settings.mode)} ` : ""}This change is recorded in the audit log.
          </p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" autoFocus onClick={() => setPendingMode(null)}>
              {MODES[settings.mode].keepLabel}
            </button>
            <button
              type="button"
              onClick={confirmMode}
              style={CONFIRM_BUTTON_STYLE[MODES[pendingMode].tone]}
            >
              {MODES[pendingMode].confirmLabel}
            </button>
          </div>
        </EditModal>
      )}
    </div>
  );
}
