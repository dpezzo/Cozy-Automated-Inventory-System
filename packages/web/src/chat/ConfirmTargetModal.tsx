import { useState } from "react";
import { EditModal } from "../components/EditModal";
import { ErrorBanner } from "../components/ErrorBanner";
import { targetLabel, type ChatTarget } from "./chatApi";

/**
 * Asks the person to type the store and environment, for example "ALPINE LIVE", before a risky change goes ahead.
 * The button names the target too, so the wrong target is hard to confirm by habit.
 */
export function ConfirmTargetModal({
  target,
  title,
  description,
  actionLabel,
  danger,
  onConfirm,
  onClose,
}: {
  target: ChatTarget;
  title: string;
  description: React.ReactNode;
  actionLabel: string;
  danger?: boolean;
  onConfirm: (typed: string) => Promise<void>;
  onClose: () => void;
}) {
  const label = targetLabel(target);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = typed.trim().toUpperCase() === label;

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(typed.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work.");
      setBusy(false);
    }
  }

  return (
    <EditModal title={title} onClose={onClose} width={520}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
        <div>{description}</div>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span>
            To confirm, type <strong>{label}</strong>
          </span>
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoFocus
            aria-label={`Type ${label} to confirm`}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches && !busy) void go();
            }}
          />
        </label>
        {error && <ErrorBanner message={error} />}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={danger ? "danger" : "primary"} disabled={!matches || busy} onClick={() => void go()}>
            {busy ? "Working..." : actionLabel}
          </button>
        </div>
      </div>
    </EditModal>
  );
}
