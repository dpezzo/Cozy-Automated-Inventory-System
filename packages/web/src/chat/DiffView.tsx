import type { SectionChange } from "./contentDiff";

/** Before-and-after view of an answer change: red lines are removed, green lines are added. */
export function DiffView({ changes, emptyText = "No changes." }: { changes: SectionChange[]; emptyText?: string }) {
  if (changes.length === 0) return <p style={{ color: "var(--muted)", margin: 0 }}>{emptyText}</p>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: 320, overflow: "auto" }}>
      {changes.map((c) => (
        <div key={c.section}>
          <strong>{c.section}</strong>
          {c.removed.map((l, i) => (
            <div key={`r${i}`} style={{ background: "var(--red-soft)", color: "var(--red)", padding: "3px 8px", margin: "2px 0", borderRadius: 4, whiteSpace: "pre-wrap" }}>
              Removed: {l}
            </div>
          ))}
          {c.added.map((l, i) => (
            <div key={`a${i}`} style={{ background: "var(--green-soft)", color: "var(--green)", padding: "3px 8px", margin: "2px 0", borderRadius: 4, whiteSpace: "pre-wrap" }}>
              Added: {l}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
