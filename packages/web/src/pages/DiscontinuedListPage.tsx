import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PackageX, Inbox } from "lucide-react";
import { api, type DiscontinuedItem } from "../api";
import { useAuth } from "../AuthContext";
import { InstructionsCard } from "../components/InstructionsCard";
import { ErrorBanner } from "../components/ErrorBanner";
import { friendlyError } from "../lib/errors";
import { formatEastern } from "../lib/format";

type Show = "listed" | "brought-back" | "all";

/**
 * The hub's running list of products Olliix has discontinued, built from every
 * "Discontinued Items Notification" uploaded or emailed in. Olliix's emails only
 * cover the past 7 days, so this list is the only full record. "Bring back"
 * takes an item off the list for runs (so a product Cale reactivated is not
 * proposed No Longer Available again on low stock) without deleting it, since
 * the next email would just re-add it.
 */
export default function DiscontinuedListPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [items, setItems] = useState<DiscontinuedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("listed");
  const [busyUpc, setBusyUpc] = useState<string | null>(null);

  useEffect(() => {
    api
      .listDiscontinuedItems()
      .then(setItems)
      .catch((err) => setError(friendlyError(err, "Failed to load the discontinued list.")))
      .finally(() => setLoading(false));
  }, []);

  const listedCount = items.filter((i) => i.revivedAt === null).length;
  const broughtBackCount = items.length - listedCount;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (show === "listed" && i.revivedAt !== null) return false;
      if (show === "brought-back" && i.revivedAt === null) return false;
      if (!q) return true;
      return [i.itemNo, i.normalizedUpc, i.description, i.division, i.category].some((v) => (v ?? "").toLowerCase().includes(q));
    });
  }, [items, search, show]);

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
      setItems(await api.listDiscontinuedItems());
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

  const columns = isAdmin ? 7 : 6;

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
          "If a discontinued product is coming back (Olliix restocked it, or you reactivated it in Miva), click Bring back so runs stop proposing No Longer Available for it.",
          "Bringing an item back changes nothing in Miva by itself. If Olliix discontinues it again later, it returns to the list on its own.",
          "Undo puts an item straight back on the list.",
        ]}
      />
      <div className="card">
        <Link to="/settings">Back to settings</Link>
      </div>
      {error && <ErrorBanner message={error} />}
      <div className="card">
        <div className="filters">
          <label>
            Show{" "}
            <select value={show} onChange={(e) => setShow(e.target.value as Show)}>
              <option value="listed">On the list ({listedCount})</option>
              <option value="brought-back">Brought back ({broughtBackCount})</option>
              <option value="all">All ({items.length})</option>
            </select>
          </label>
          <input
            type="text"
            placeholder="Search item no, UPC, description, or category"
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
