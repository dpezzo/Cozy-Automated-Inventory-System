import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

/**
 * Pop-up window for every add/edit form (vendors, users), so it is clear what is being edited.
 * Escape closes it; clicking the dimmed background deliberately does not, so a stray click never
 * throws away unsaved changes.
 */
export function EditModal({ title, onClose, children, width = 960 }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.4)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 100,
        padding: 16,
      }}
    >
      <div className="card" style={{ width: `min(${width}px, 100%)`, maxHeight: "92vh", overflow: "auto", margin: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <h3 style={{ margin: 0 }}>{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" style={{ padding: "4px 8px" }}>
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
