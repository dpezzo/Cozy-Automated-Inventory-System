import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PackageX, Inbox, Undo2, RotateCcw } from "lucide-react";
import { api, type DiscontinuedItem, type DiscontinuedListPageData } from "../api";
import { useAuth } from "../AuthContext";
import { InstructionsCard } from "../components/InstructionsCard";
import { ErrorBanner } from "../components/ErrorBanner";
import { friendlyError } from "../lib/errors";
import { formatEastern } from "../lib/format";

type Show = "listed" | "brought-back" | "all";

/** Dropship Inventory Management value as words, matching the approved Miva field description. */
function dsLabel(value: string): string {
  const v = value.trim();
  if (v === "") return "Not managed (blank)";
  if (v === "1") return "Managed (1)";
  if (v === "2") return "Managed, no Shopping feed (2)";
  if (v === "3") return "Retired (3)";
  return v;
}

const DECISION_LABEL: Record<string, string> = {
  APPROVED: "approved",
  APPROVED_WARNING_ACK: "approved",
  REJECTED: "rejected",
};

function MivaCell({ item }: { item: DiscontinuedItem }) {
  if (item.miva.length === 0) return <span style={{ color: "var(--muted)" }}>Not in Miva</span>;
  return (
    <>
      {item.miva.map((m) => (
        <div key={m.productCode} style={{ whiteSpace: "nowrap" }}>
          <span title={m.productName}>{m.productCode}</span>: <strong>{m.simpleInventory || "(blank)"}</strong>
          <div style={{ fontSize: 12, color: m.dsInvMgt.trim() === "3" ? "var(--amber)" : "var(--muted)" }}>
            {dsLabel(m.dsInvMgt)}
            {m.active === "0" ? " · inactive" : ""}
          </div>
        </div>
      ))}
    </>
  );
}

function LastRunCell({ item, hasRun, vendorLabel }: { item: DiscontinuedItem; hasRun: boolean; vendorLabel: string }) {
  if (!hasRun) return <span style={{ color: "var(--muted)" }}>-</span>;
  if (item.lastRun.length === 0) return <span style={{ color: "var(--muted)" }}>Not in run</span>;
  return (
    <>
      {item.lastRun.map((r, idx) => {
        const missing = r.matchOutcome.startsWith("MISSING");
        const proposal =
          r.reviewClass === "BLOCKED" ? (
            <span className="pill blocked">Blocked</span>
          ) : !r.changed ? (
            <span style={{ color: "var(--muted)" }}>No change</span>
          ) : (
            <strong>→ {r.proposedStatus}</strong>
          );
        const decided = DECISION_LABEL[r.decision];
        return (
          <div key={`${r.productCode ?? "none"}-${idx}`} style={{ whiteSpace: "nowrap" }}>
            {missing ? `Not in ${vendorLabel} file` : `${vendorLabel} qty ${r.vendorQty ?? "?"}`} · {proposal}
            <div style={{ fontSize: 12, color: "var(--muted)" }}>
              {r.productCode ?? "No Miva match"}
              {decided ? ` · ${decided}` : ""}
            </div>
          </div>
        );
      })}
    </>
  );
}

function SourceCell({ item, vendorLabel }: { item: DiscontinuedItem; vendorLabel: string }) {
  if (item.source === "list") {
    return (
      <>
        {vendorLabel} discontinued list
        <div style={{ fontSize: 12, color: "var(--muted)" }}>{item.discontinuedDate ? `discontinued ${item.discontinuedDate}` : "no date given"}</div>
      </>
    );
  }
  return (
    <>
      {vendorLabel} inventory file
      <div style={{ fontSize: 12, color: "var(--muted)" }}>{item.vendorPhase ? `status: ${item.vendorPhase}` : "no longer flagged in the latest file"}</div>
    </>
  );
}

/**
 * Every product a vendor has told us is discontinued, from either signal: a separate
 * discontinued-items file (Olliix's emailed notification; its emails only cover the past
 * 7 days, so the hub's stored list is the full record) or the vendor's own inventory file
 * (Gobi's Product Phase, or a simple CSV vendor's status column, read from its latest run).
 * Each item is cross-referenced with Miva and the vendor's latest run. "Bring back" stops
 * runs treating an item as discontinued without deleting anything.
 */
export default function DiscontinuedListPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [params, setParams] = useSearchParams();
  const requestedVendor = params.get("vendor") ?? undefined;
  const [data, setData] = useState<DiscontinuedListPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("listed");
  const [onlyInMiva, setOnlyInMiva] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkProgress, setBulkProgress] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api
      .listDiscontinuedItems(requestedVendor)
      .then((d) => {
        setData(d);
        setSelected(new Set());
      })
      .catch((err) => setError(friendlyError(err, "Failed to load the discontinued list.")))
      .finally(() => setLoading(false));
  }, [requestedVendor]);

  const vendor = data?.vendor ?? null;
  const vendorLabel = vendor?.vendorLabel ?? "Vendor";
  const threshold = vendor?.discontinuedThreshold ?? null;
  const items = data?.items ?? [];
  const listedCount = items.filter((i) => i.revivedAt === null).length;
  const broughtBackCount = items.length - listedCount;
  const inMivaCount = items.filter((i) => i.miva.length > 0).length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (show === "listed" && i.revivedAt !== null) return false;
      if (show === "brought-back" && i.revivedAt === null) return false;
      if (onlyInMiva && i.miva.length === 0) return false;
      if (!q) return true;
      return [i.itemNo, i.normalizedUpc, i.description, i.division, i.category, ...i.miva.map((m) => m.productCode)].some((v) =>
        (v ?? "").toLowerCase().includes(q),
      );
    });
  }, [items, search, show, onlyInMiva]);

  const lowStock = threshold !== null ? `fewer than ${threshold}` : "low stock";

  /** Confirm text for one item or several; the "comes back" rule differs by where the item came from. */
  function confirmText(targets: DiscontinuedItem[], broughtBack: boolean): string {
    const one = targets.length === 1;
    const what = one ? (targets[0]!.itemNo ?? targets[0]!.normalizedUpc) : `these ${targets.length} items`;
    const it = one ? "it" : "them";
    if (!broughtBack) {
      return `Undo bringing back ${what}?\n\nRuns will treat ${it} as discontinued again (No Longer Available when ${vendorLabel} has ${lowStock}).`;
    }
    const notes: string[] = [];
    if (targets.some((t) => t.source === "list")) {
      notes.push(`Items from ${vendorLabel}'s discontinued list go back on the list on their own if ${vendorLabel} discontinues them again with a newer date.`);
    }
    if (targets.some((t) => t.source !== "list")) {
      notes.push(`Items flagged by ${vendorLabel}'s own file stay brought back, even while the file still calls them discontinued, until you click Undo.`);
    }
    return `Bring back ${what}?\n\nRuns will stop treating ${it} as discontinued, so ${lowStock} in ${vendorLabel}'s file shows as SOLD OUT instead of No Longer Available. ${notes.join(" ")}\n\nThis does not change anything in Miva.`;
  }

  /** Bring back (or undo) one or more items after a single confirm, then reload the list. */
  async function applyBroughtBack(targets: DiscontinuedItem[], broughtBack: boolean) {
    if (!vendor || targets.length === 0) return;
    if (!window.confirm(confirmText(targets, broughtBack))) return;
    setBusyKey(targets.length === 1 ? targets[0]!.normalizedUpc : "bulk");
    setError(null);
    const failed: string[] = [];
    try {
      for (let n = 0; n < targets.length; n++) {
        const t = targets[n]!;
        if (targets.length > 1) setBulkProgress(`Saving ${n + 1} of ${targets.length}...`);
        try {
          await api.setDiscontinuedItemBroughtBack(vendor.vendorKey, t.normalizedUpc, broughtBack);
        } catch (err) {
          console.error(err);
          failed.push(t.itemNo ?? t.normalizedUpc);
        }
      }
      setData(await api.listDiscontinuedItems(vendor.vendorKey));
      setSelected(new Set());
      if (failed.length > 0) {
        setError(`${failed.length} of ${targets.length} could not be updated: ${failed.join(", ")}. Please try again.`);
      }
    } catch (err) {
      console.error(err);
      setError(friendlyError(err, "Failed to update the items."));
    } finally {
      setBusyKey(null);
      setBulkProgress(null);
    }
  }

  // Bulk actions only touch selected rows that are currently shown, so a hidden selection never changes.
  const selectedShown = filtered.filter((i) => selected.has(i.normalizedUpc));
  const selectedListed = selectedShown.filter((i) => i.revivedAt === null);
  const selectedBroughtBack = selectedShown.filter((i) => i.revivedAt !== null);
  const allShownSelected = filtered.length > 0 && filtered.every((i) => selected.has(i.normalizedUpc));

  function toggleSelect(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelectAllShown() {
    setSelected(allShownSelected ? new Set() : new Set(filtered.map((i) => i.normalizedUpc)));
  }

  // Fills the rest of the viewport, same technique as the Activity Log and Run History tables.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [tableHeight, setTableHeight] = useState(400);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    function recompute() {
      if (!el) return;
      setTableHeight(Math.max(200, window.innerHeight - el.getBoundingClientRect().top - 54));
    }
    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(document.body);
    window.addEventListener("resize", recompute);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", recompute);
    };
  }, []);

  const columns = isAdmin ? 10 : 8;
  const snapshot = data?.mivaSnapshot ?? null;
  const latestRun = data?.latestRun ?? null;
  const vendors = data?.vendors ?? [];

  return (
    <div>
      <div className="page-header">
        <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <PackageX size={24} strokeWidth={2.25} /> Discontinued List
        </h2>
        <InstructionsCard
          pageKey="discontinued-list"
          description="Every product a vendor has told us is discontinued, for each vendor with a Discontinued threshold. It comes either from a separate discontinued-items file (Olliix's emailed notification, which only covers the past 7 days, so this list is the full record) or from the vendor's own inventory file (Gobi's Product Phase, or a status column set in Manage Vendors). A discontinued product becomes No Longer Available when the vendor has fewer than its Discontinued threshold."
          steps={[
            "Pick the vendor at the top.",
            "The Miva column shows what the store has today (from the latest catalog snapshot); the Latest run column shows the vendor's quantity and what the hub proposed in its most recent run.",
            "If a discontinued product is coming back (the vendor restocked it, or you reactivated it in Miva), click Bring back so runs stop proposing No Longer Available for it. To do several at once, tick their boxes (or the box at the top to select everything shown) and use Bring back selected or Undo selected.",
            "Bringing an item back changes nothing in Miva by itself. Undo puts it straight back.",
            "Olliix list items return to the list on their own if Olliix discontinues them again with a newer date. Items flagged by a vendor's own file stay brought back until you click Undo.",
          ]}
        />
        <Link to="/settings" className="page-header-link">← Back to settings</Link>
      </div>
      {error && <ErrorBanner message={error} />}
      <div className="card">
        {vendors.length === 0 && !loading ? (
          <p style={{ margin: 0, color: "var(--muted)" }}>
            No vendor has discontinued handling yet. Set a Discontinued threshold on a vendor in Manage Vendors.
          </p>
        ) : (
          <>
            <div className="filters" style={{ marginBottom: 8 }}>
              <label>
                Vendor{" "}
                <select value={vendor?.vendorKey ?? ""} onChange={(e) => setParams({ vendor: e.target.value })}>
                  {vendors.map((v) => (
                    <option key={v.vendorKey} value={v.vendorKey}>
                      {v.vendorLabel}
                    </option>
                  ))}
                </select>
              </label>
              <span style={{ color: "var(--muted)", fontSize: 13 }}>
                {threshold !== null ? `Discontinued threshold: ${threshold}` : "No Discontinued threshold set, so runs ignore this list."}
                {vendor && !vendor.hasList ? ` · discontinued items come from ${vendorLabel}'s own inventory file (latest run).` : ""}
              </span>
            </div>
            <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
              Miva column:{" "}
              {snapshot
                ? `catalog snapshot ${snapshot.filename} from ${formatEastern(snapshot.uploadedAt)}${snapshot.site ? ` (${snapshot.site === "live" ? "Live" : "Dev"})` : ""}. Pull a fresh one on Home for current values.`
                : "no catalog snapshot stored yet. Pull one on Home."}
              <br />
              Latest run column:{" "}
              {latestRun ? (
                <>
                  <Link to={`/runs/${latestRun.id}`}>
                    {vendorLabel} run {latestRun.runDate}
                  </Link>{" "}
                  (created {formatEastern(latestRun.createdAt)}).
                </>
              ) : (
                `no ${vendorLabel} run yet.`
              )}
            </p>
          </>
        )}
        {isAdmin && (
          // Always rendered (buttons just disable) so ticking a box never shifts the table under the mouse.
          <div className="toolbar" style={{ marginBottom: 8 }}>
            <button
              className="success"
              onClick={() => applyBroughtBack(selectedListed, true)}
              disabled={busyKey !== null || selectedListed.length === 0}
            >
              <RotateCcw size={16} /> Bring back selected ({selectedListed.length})
            </button>
            <button onClick={() => applyBroughtBack(selectedBroughtBack, false)} disabled={busyKey !== null || selectedBroughtBack.length === 0}>
              <Undo2 size={16} /> Undo selected ({selectedBroughtBack.length})
            </button>
            <button onClick={() => setSelected(new Set())} disabled={busyKey !== null || selectedShown.length === 0}>
              Clear selection
            </button>
            {bulkProgress && <span style={{ color: "var(--muted)" }}>{bulkProgress}</span>}
          </div>
        )}
        <div className="filters">
          <label>
            Show{" "}
            <select value={show} onChange={(e) => setShow(e.target.value as Show)}>
              <option value="listed">Discontinued ({listedCount})</option>
              <option value="brought-back">Brought back ({broughtBackCount})</option>
              <option value="all">All ({items.length})</option>
            </select>
          </label>
          <label>
            <input type="checkbox" checked={onlyInMiva} onChange={(e) => setOnlyInMiva(e.target.checked)} /> Only products in Miva ({inMivaCount})
          </label>
          <input
            type="text"
            placeholder="Search item no, UPC/SKU, product code, description"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 340 }}
          />
          <span style={{ marginLeft: "auto", color: "var(--muted)" }}>
            Showing {filtered.length} of {items.length}          </span>
        </div>
        <div className="table-scroll" ref={scrollRef} style={{ height: tableHeight, maxHeight: tableHeight }}>
          <table>
            <thead>
              <tr>
                {isAdmin && (
                  <th>
                    <input
                      type="checkbox"
                      checked={allShownSelected}
                      onChange={toggleSelectAllShown}
                      disabled={filtered.length === 0 || busyKey !== null}
                      title="Select all items currently shown"
                    />
                  </th>
                )}
                <th>Item No</th>
                <th>UPC / SKU</th>
                <th>Description</th>
                <th>Category</th>
                <th>Source</th>
                <th>Miva</th>
                <th>Latest run</th>
                <th>Status</th>
                {isAdmin && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {filtered.map((i) => (
                <tr key={i.normalizedUpc}>
                  {isAdmin && (
                    <td>
                      <input
                        type="checkbox"
                        checked={selected.has(i.normalizedUpc)}
                        onChange={() => toggleSelect(i.normalizedUpc)}
                        disabled={busyKey !== null}
                      />
                    </td>
                  )}
                  <td>{i.itemNo ?? "-"}</td>
                  <td>{i.normalizedUpc}</td>
                  <td>{i.description ?? "-"}</td>
                  <td>{[i.division, i.category].filter(Boolean).join(" / ") || "-"}</td>
                  <td>
                    <SourceCell item={i} vendorLabel={vendorLabel} />
                  </td>
                  <td>
                    <MivaCell item={i} />
                  </td>
                  <td>
                    <LastRunCell item={i} hasRun={latestRun !== null} vendorLabel={vendorLabel} />
                  </td>
                  <td>
                    {i.revivedAt === null ? (
                      <span className="pill blocked">Discontinued</span>
                    ) : (
                      <span title={`Brought back ${formatEastern(i.revivedAt)}${i.revivedByName ? ` by ${i.revivedByName}` : ""}`}>
                        <span className="pill clean">Brought back</span>{" "}
                        <span style={{ fontSize: 12, color: "var(--muted)" }}>
                          {formatEastern(i.revivedAt)}
                          {i.revivedByName ? ` · ${i.revivedByName}` : ""}
                        </span>
                      </span>
                    )}
                  </td>
                  {isAdmin && (
                    <td>
                      {i.revivedAt === null ? (
                        <button onClick={() => applyBroughtBack([i], true)} disabled={busyKey !== null}>
                          {busyKey === i.normalizedUpc ? "Saving..." : "Bring back"}
                        </button>
                      ) : (
                        <button onClick={() => applyBroughtBack([i], false)} disabled={busyKey !== null}>
                          {busyKey === i.normalizedUpc ? "Saving..." : "Undo"}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
              {!loading && filtered.length === 0 && (
                <tr>
                  <td colSpan={columns} style={{ color: "var(--muted)" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Inbox size={16} />
                      {items.length === 0
                        ? vendor?.hasList
                          ? "No discontinued items yet. Upload a Discontinued Items Notification on Home."
                          : `Nothing is flagged as discontinued in ${vendorLabel}'s latest run.`
                        : "No items match."}
                    </span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
