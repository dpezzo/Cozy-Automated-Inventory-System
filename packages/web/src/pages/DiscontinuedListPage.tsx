import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PackageX, Inbox } from "lucide-react";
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

function LastRunCell({ item, hasRun }: { item: DiscontinuedItem; hasRun: boolean }) {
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
            {missing ? "Not in Olliix file" : `Olliix qty ${r.vendorQty ?? "?"}`} · {proposal}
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

/**
 * The hub's running list of products Olliix has discontinued, built from every
 * "Discontinued Items Notification" uploaded or emailed in. Olliix's emails only
 * cover the past 7 days, so this list is the only full record. Each item is
 * cross-referenced with Miva (latest catalog snapshot) and with the latest
 * Olliix run. "Bring back" takes an item off the list for runs without deleting
 * it, since the next email would just re-add it.
 */
export default function DiscontinuedListPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [data, setData] = useState<DiscontinuedListPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("listed");
  const [onlyInMiva, setOnlyInMiva] = useState(false);
  const [busyUpc, setBusyUpc] = useState<string | null>(null);

  useEffect(() => {
    api
      .listDiscontinuedItems()
      .then(setData)
      .catch((err) => setError(friendlyError(err, "Failed to load the discontinued list.")))
      .finally(() => setLoading(false));
  }, []);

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

  async function setBroughtBack(item: DiscontinuedItem, broughtBack: boolean) {
    const label = item.itemNo ?? item.normalizedUpc;
    const question = broughtBack
      ? `Bring back ${label}?\n\nRuns will stop treating it as discontinued, so low Olliix stock shows as SOLD OUT instead of No Longer Available. ` +
        `It goes back on the list on its own if Olliix discontinues it again with a newer date.\n\nThis does not change anything in Miva.`
      : `Put ${label} back on the discontinued list?\n\nRuns will treat it as discontinued again (No Longer Available when Olliix has fewer than 10).`;
    if (!window.confirm(question)) return;
    setBusyUpc(item.normalizedUpc);
    setError(null);
    try {
      await api.setDiscontinuedItemBroughtBack(item.normalizedUpc, broughtBack);
      setData(await api.listDiscontinuedItems());
    } catch (err) {
      console.error(err);
      setError(friendlyError(err, "Failed to update the item."));
    } finally {
      setBusyUpc(null);
    }
  }

  // Fills the rest of the viewport, same technique as the Activity Log and Run History tables.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [tableHeight, setTableHeight] = useState(400);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    function recompute() {
      if (!el) return;
      setTableHeight(Math.max(200, window.innerHeight - el.getBoundingClientRect().top - 64));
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

  const columns = isAdmin ? 9 : 8;
  const snapshot = data?.mivaSnapshot ?? null;
  const latestRun = data?.latestRun ?? null;

  return (
    <div>
      <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <PackageX size={24} strokeWidth={2.25} /> Discontinued List
      </h2>
      <InstructionsCard
        pageKey="discontinued-list"
        description="Every product Olliix has told us is discontinued, collected from each Discontinued Items Notification. Olliix's emails only cover the past 7 days, so this list is the full record. A listed product becomes No Longer Available when Olliix has fewer than 10 in stock, or is proposed No Longer Available if it drops out of Olliix's file."
        steps={[
          "Upload each Discontinued Items Notification on Home (or let Autopilot read it from the mailbox) to keep this list complete.",
          "The Miva column shows what the store has today for each item (from the latest catalog snapshot), and the Latest run column shows Olliix's quantity and what the hub proposed in the most recent Olliix run.",
          "If a discontinued product is coming back (Olliix restocked it, or you reactivated it in Miva), click Bring back so runs stop proposing No Longer Available for it.",
          "Bringing an item back changes nothing in Miva by itself. If Olliix discontinues it again later, it returns to the list on its own. Undo puts an item straight back on the list.",
        ]}
      />
      <div className="card">
        <Link to="/settings">Back to settings</Link>
      </div>
      {error && <ErrorBanner message={error} />}
      <div className="card">
        <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
          Miva column:{" "}
          {snapshot
            ? `catalog snapshot ${snapshot.filename} from ${formatEastern(snapshot.uploadedAt)}${snapshot.site ? ` (${snapshot.site === "live" ? "Live" : "Dev"})` : ""}. Pull a fresh one on Home for current values.`
            : "no catalog snapshot stored yet. Pull one on Home."}
          <br />
          Latest run column:{" "}
          {latestRun ? (
            <>
              <Link to={`/runs/${latestRun.id}`}>Olliix run {latestRun.runDate}</Link> (created {formatEastern(latestRun.createdAt)}).
            </>
          ) : (
            "no Olliix run yet."
          )}
        </p>
        <div className="filters">
          <label>
            Show{" "}
            <select value={show} onChange={(e) => setShow(e.target.value as Show)}>
              <option value="listed">On the list ({listedCount})</option>
              <option value="brought-back">Brought back ({broughtBackCount})</option>
              <option value="all">All ({items.length})</option>
            </select>
          </label>
          <label>
            <input type="checkbox" checked={onlyInMiva} onChange={(e) => setOnlyInMiva(e.target.checked)} /> Only products in Miva ({inMivaCount})
          </label>
          <input
            type="text"
            placeholder="Search item no, UPC, product code, description"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 340 }}
          />
          <span style={{ marginLeft: "auto", color: "var(--muted)" }}>
            Showing {filtered.length} of {items.length}
          </span>
        </div>
        <div className="table-scroll" ref={scrollRef} style={{ height: tableHeight, maxHeight: tableHeight }}>
          <table>
            <thead>
              <tr>
                <th>Item No</th>
                <th>UPC</th>
                <th>Description</th>
                <th>Category</th>
                <th>Discontinued</th>
                <th>Miva</th>
                <th>Latest run</th>
                <th>Status</th>
                {isAdmin && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {filtered.map((i) => (
                <tr key={i.normalizedUpc}>
                  <td>{i.itemNo ?? "-"}</td>
                  <td>{i.normalizedUpc}</td>
                  <td>{i.description ?? "-"}</td>
                  <td>{[i.division, i.category].filter(Boolean).join(" / ") || "-"}</td>
                  <td>{i.discontinuedDate ?? "-"}</td>
                  <td>
                    <MivaCell item={i} />
                  </td>
                  <td>
                    <LastRunCell item={i} hasRun={latestRun !== null} />
                  </td>
                  <td>
                    {i.revivedAt === null ? (
                      <span className="pill blocked">On list</span>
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
                        <button onClick={() => setBroughtBack(i, true)} disabled={busyUpc !== null}>
                          {busyUpc === i.normalizedUpc ? "Saving..." : "Bring back"}
                        </button>
                      ) : (
                        <button onClick={() => setBroughtBack(i, false)} disabled={busyUpc !== null}>
                          {busyUpc === i.normalizedUpc ? "Saving..." : "Undo"}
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
                      {items.length === 0 ? "No discontinued items yet. Upload a Discontinued Items Notification on Home." : "No items match."}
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
