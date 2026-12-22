import { useEffect, useMemo, useRef, useState } from "react";
import {
  Layers,
  Download,
  Search,
  Columns,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  ExternalLink,
} from "lucide-react";
import { api, ApiRequestError, type FileRecord, type MivaCatalogRow, type CatalogViewConfig, type CatalogViewsPayload, type FeatureFlags } from "../api";
import { useAuth } from "../AuthContext";
import { CatalogViewsBar } from "../components/CatalogViewsBar";
import { InstructionsCard } from "../components/InstructionsCard";
import { ErrorBanner } from "../components/ErrorBanner";
import { loadFromStorage, saveToStorage } from "../lib/storage";
import { buildCsv, downloadTextFile } from "../lib/csv";
import { formatEastern } from "../lib/format";

interface ColumnDef {
  key: string;
  label: string;
  get: (r: MivaCatalogRow) => string;
  defaultWidth: number;
  /** false for columns that aren't plain text (image, link) -- skips the per-column filter dropdown. */
  filterable?: boolean;
  render?: (r: MivaCatalogRow) => React.ReactNode;
  title?: string;
}

const HIDDEN_COLUMNS_KEY = "cw-catalog-hidden-columns-v1";
const COLUMN_WIDTHS_KEY = "cw-catalog-column-widths-v1";
const VENDOR_BRANDS_ONLY_KEY = "cw-catalog-vendor-brands-only-v1";
const COLUMN_ORDER_KEY = "cw-catalog-column-order-v1";
/** Which saved view was last applied in this browser; the view itself lives on the server. */
const ACTIVE_VIEW_KEY = "cw-catalog-active-view-v1";

// Fixed row height + windowing: with ~8,000 rows, rendering every <tr> makes
// any state change (a column toggle, a filter, a sort) feel laggy, since the
// browser can't paint until the whole table has been re-rendered and
// reconciled. Only rows actually scrolled into view (plus overscan) are
// rendered as real <tr> elements; two spacer rows hold the scrollbar's
// correct total height.
const ROW_HEIGHT = 52;
const OVERSCAN = 8;

// A near-unique column (GTIN, MPN, product code) can have thousands of
// distinct values -- rendering all of them as checkboxes in the filter
// popover is what actually made it "not open": it does open, it's just
// synchronously rendering thousands of DOM nodes first. Same fix as the
// main table's row windowing, just capped instead of scrolled: show the
// first N and tell the user to type to narrow down further.
const MAX_FILTER_VALUES_SHOWN = 200;

function CopyableCode({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const [hover, setHover] = useState(false);

  async function copy(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // clipboard API unavailable (e.g. insecure context) -- nothing more we can do
    }
  }

  if (!value) return <>-</>;
  return (
    <span
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
    >
      {value}
      {hover && (
        <button
          onClick={copy}
          title="Copy product code"
          style={{ padding: "0 4px", fontSize: 11, lineHeight: "16px" }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      )}
    </span>
  );
}

/** Normalizes Miva's native active flag (raw API value or a legacy "1"/"0" CSV export) to "Yes"/"No", matching how Miva's own admin displays it. */
function formatActive(raw: string | undefined): string {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "1" || v === "true" || v === "yes") return "Yes";
  if (v === "0" || v === "false" || v === "no") return "No";
  return "";
}

const COLUMNS: ColumnDef[] = [
  {
    key: "thumbnail",
    label: "Image",
    get: () => "",
    defaultWidth: 60,
    filterable: false,
    render: (r) =>
      r.thumbnailUrl ? (
        <img
          src={r.thumbnailUrl}
          alt=""
          style={{ height: 40, maxWidth: 40, objectFit: "contain", display: "block" }}
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
          }}
        />
      ) : (
        ""
      ),
  },
  {
    key: "parentCode",
    label: "Parent code",
    get: (r) => r.parentCode ?? "",
    defaultWidth: 140,
    title: "This variant's parent product code, if applicable.",
  },
  {
    key: "productCode",
    label: "Product code",
    get: (r) => r.productCode ?? "",
    defaultWidth: 160,
    render: (r) => <CopyableCode value={r.productCode ?? ""} />,
  },
  {
    key: "active",
    label: "Active",
    get: (r) => formatActive(r.active),
    defaultWidth: 90,
    title: "Whether this product is active in Miva.",
  },
  {
    key: "productUrl",
    label: "URL",
    get: (r) => r.productUrl ?? "",
    defaultWidth: 70,
    filterable: false,
    render: (r) =>
      r.productUrl ? (
        <a
          href={r.productUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={r.productUrl}
          style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
        >
          Open <ExternalLink size={12} />
        </a>
      ) : (
        "-"
      ),
  },
  { key: "productName", label: "Product name", get: (r) => r.productName ?? "", defaultWidth: 260 },
  { key: "productType", label: "Product type", get: (r) => r.productType ?? "", defaultWidth: 110 },
  { key: "gtin", label: "GTIN", get: (r) => r.gtinRaw ?? "", defaultWidth: 130, title: "Global Trade Item Number (barcode)" },
  { key: "mpn", label: "MPN", get: (r) => r.mpnRaw ?? "", defaultWidth: 110, title: "Manufacturer Part Number" },
  { key: "brand", label: "Brand", get: (r) => r.brandRaw ?? "", defaultWidth: 130 },
  {
    key: "vendor",
    label: "Vendor",
    get: (r) => r.vendorLabels ?? "",
    defaultWidth: 130,
    title: "The active vendor whose brand list (Settings > Manage Vendors) includes this product's brand. Filter on it to see every brand that vendor carries. Blank means no active vendor carries this brand.",
  },
  {
    key: "currentStockLevel",
    label: "Stock level",
    get: (r) => (formatActive(r.trackInventory) === "Yes" ? r.currentStockLevel ?? "" : "N/A"),
    defaultWidth: 100,
    title: "This product's current on-hand stock quantity in Miva. Shows N/A when Miva's native inventory tracking is off for this product.",
  },
  {
    key: "simpleInventory",
    label: "Simple inventory",
    get: (r) => r.currentSimpleInventory ?? "",
    defaultWidth: 140,
    title: "This product's current in-stock/out-of-stock status in Miva.",
  },
  {
    key: "availability",
    label: "Availability",
    get: (r) => r.currentAvailability ?? "",
    defaultWidth: 120,
    title: "Whether this product can currently be ordered in Miva.",
  },
  { key: "restockMessage", label: "Restock message", get: (r) => r.currentRestockMessage ?? "", defaultWidth: 160 },
  {
    key: "dataFeed",
    label: "Datafeed",
    get: (r) => r.currentDataFeed ?? "",
    defaultWidth: 100,
    title: "Whether this product is included in Miva's data feed exports.",
  },
  {
    key: "shoppingFeed",
    label: "Shopping feed",
    get: (r) => r.currentShoppingFeed ?? "",
    defaultWidth: 120,
    title: "Whether this product is included in shopping/comparison feed exports.",
  },
  {
    key: "dsInvMgt",
    label: "Dropship Inventory Mgmt",
    get: (r) => r.currentDsInvMgt ?? "",
    defaultWidth: 150,
    title: "Whether this product is tracked for dropship inventory management (1 = tracking, NLA = no longer available, blank = not tracking).",
  },
];

const DEFAULT_COLUMN_ORDER = COLUMNS.map((c) => c.key);
const KNOWN_COLUMN_KEYS = new Set(DEFAULT_COLUMN_ORDER);

/** A saved order may predate a column (or name one that no longer exists): keep what is known, in its order, then append anything missing. Empty means the default order. */
function resolveColumnOrder(order: string[]): string[] {
  const kept = order.filter((k) => KNOWN_COLUMN_KEYS.has(k));
  return [...kept, ...DEFAULT_COLUMN_ORDER.filter((k) => !kept.includes(k))];
}

/** A stable string for comparing two configs regardless of array/key order, so "modified" only lights up for a real difference. */
function canonicalConfig(c: CatalogViewConfig): string {
  return JSON.stringify({
    hidden: c.hiddenColumns.filter((k) => KNOWN_COLUMN_KEYS.has(k)).sort(),
    order: resolveColumnOrder(c.columnOrder),
    widths: Object.entries(c.columnWidths)
      .filter(([k]) => KNOWN_COLUMN_KEYS.has(k))
      .sort(([a], [b]) => a.localeCompare(b)),
    filters: Object.entries(c.columnFilters)
      .filter(([k]) => KNOWN_COLUMN_KEYS.has(k))
      .map(([k, v]): [string, string[]] => [k, [...v].sort()])
      .sort(([a], [b]) => a.localeCompare(b)),
    sort: c.sortKey !== null && KNOWN_COLUMN_KEYS.has(c.sortKey) ? [c.sortKey, c.sortDir] : null,
    vendorBrandsOnly: c.vendorBrandsOnly,
  });
}

export default function CatalogPage() {
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>("");
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  // Saved views are behind an admin switch (Settings > Features). Until it is known to be on, the page behaves exactly as it did before views existed.
  const [features, setFeatures] = useState<FeatureFlags | null>(null);
  const viewsEnabled = features?.catalogViews === true;
  const [viewsPayload, setViewsPayload] = useState<CatalogViewsPayload | null>(null);
  const [activeViewId, setActiveViewId] = useState<string | null>(() => loadFromStorage<string | null>(ACTIVE_VIEW_KEY, null));
  const [viewsBusy, setViewsBusy] = useState(false);
  const [viewsError, setViewsError] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [loadedRows, setRows] = useState<MivaCatalogRow[]>([]);
  const [vendorBrandGroups, setVendorBrandGroups] = useState<{ vendorKey: string; vendorLabel: string; brands: string[] }[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mivaApiConfigured, setMivaApiConfigured] = useState(false);
  const [activeSite, setActiveSite] = useState<"development" | "live" | null>(null);
  const [pulling, setPulling] = useState(false);
  const [pullMessage, setPullMessage] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activeBrands, setActiveBrands] = useState<string[]>([]);
  const [vendorBrandsOnly, setVendorBrandsOnly] = useState<boolean>(() =>
    loadFromStorage<boolean>(VENDOR_BRANDS_ONLY_KEY, true),
  );
  const [columnFilterValues, setColumnFilterValues] = useState<Record<string, Set<string>>>({});
  const [openFilterColumn, setOpenFilterColumn] = useState<string | null>(null);
  const [popoverSearch, setPopoverSearch] = useState("");
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(
    () => new Set(loadFromStorage<string[]>(HIDDEN_COLUMNS_KEY, [])),
  );
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() =>
    loadFromStorage<Record<string, number>>(COLUMN_WIDTHS_KEY, {}),
  );
  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    const stored = loadFromStorage<string[]>(COLUMN_ORDER_KEY, DEFAULT_COLUMN_ORDER);
    const known = new Set(DEFAULT_COLUMN_ORDER);
    const kept = stored.filter((k) => known.has(k));
    const missing = DEFAULT_COLUMN_ORDER.filter((k) => !kept.includes(k));
    return [...kept, ...missing];
  });
  const [draggedColumnKey, setDraggedColumnKey] = useState<string | null>(null);
  const [dragOverColumnKey, setDragOverColumnKey] = useState<string | null>(null);
  const resizing = useRef<{ key: string; startX: number; startWidth: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [containerHeight, setContainerHeight] = useState(600);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight);
    const observer = new ResizeObserver(() => setViewportHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Fill the rest of the viewport below the table's own top offset, instead
  // of the shared .table-scroll class's fixed 65vh cap, which leaves a lot of
  // dead space on a tall browser window. The trailing 64px accounts for the
  // space still below the scroll container: the enclosing .card's bottom
  // padding and margin (20px + 20px) plus .main's bottom padding (24px) --
  // without it the page was ~40px taller than the viewport, forcing a whole
  // second (outer) scrollbar even though only the row list needs to scroll.
  useEffect(() => {
    function recomputeHeight() {
      const el = scrollRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      setContainerHeight(Math.max(240, window.innerHeight - top - 54));
    }
    recomputeHeight();
    window.addEventListener("resize", recomputeHeight);
    // The saved-views bar and the active-filters line above the table appear and disappear, which moves the table's top edge.
    const observer = cardRef.current ? new ResizeObserver(recomputeHeight) : null;
    if (observer && cardRef.current) observer.observe(cardRef.current);
    return () => {
      window.removeEventListener("resize", recomputeHeight);
      observer?.disconnect();
    };
  }, []);

  function loadFiles(selectId?: string, site: "development" | "live" | null = activeSite) {
    api.listRecentFiles("miva_snapshot").then((f) => {
      setFiles(f);
      const visible = f.filter((file) => file.sourceSite === null || file.sourceSite === site);
      if (selectId) setSelectedFile(selectId);
      else if (visible[0] && !selectedFile) setSelectedFile(visible[0].id);
    });
  }

  useEffect(() => {
    api.getMivaApiStatus().then((s) => {
      setMivaApiConfigured(s.configured);
      setActiveSite(s.activeSite);
      loadFiles(undefined, s.activeSite);
    });
    api.listActiveVendorBrands().then(setActiveBrands).catch(() => setActiveBrands([]));
    api.listVendorBrandGroups().then(setVendorBrandGroups).catch(() => setVendorBrandGroups([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Same separation as the Home page's Miva snapshot picker: a manual
  // upload (sourceSite null) always shows, but an API pull only shows while
  // its own site is the currently active one.
  const visibleFiles = files.filter((f) => f.sourceSite === null || f.sourceSite === activeSite);

  function toggleVendorBrandsOnly() {
    setVendorBrandsOnly((prev) => {
      const next = !prev;
      saveToStorage(VENDOR_BRANDS_ONLY_KEY, next);
      return next;
    });
  }

  async function pullLatest() {
    setPulling(true);
    setPullMessage(null);
    setError(null);
    try {
      const result = await api.pullMivaSnapshot();
      setPullMessage(
        result.duplicateWarning ?? `Pulled: ${result.file.originalFilename} (${result.file.rowCount ?? "?"} rows)`,
      );
      loadFiles(result.file.id);
    } catch (err) {
      console.error(err);
      setError(err instanceof ApiRequestError ? err.body.message : "Failed to pull catalog from Miva.");
    } finally {
      setPulling(false);
    }
  }

  useEffect(() => {
    if (!selectedFile) {
      setRows([]);
      return;
    }
    setLoading(true);
    setError(null);
    setColumnFilterValues({});
    setSortKey(null);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
    api
      .getCatalogRows(selectedFile)
      .then(setRows)
      .catch((err) => setError(err instanceof ApiRequestError ? err.body.message : "Failed to load catalog."))
      .finally(() => setLoading(false));
  }, [selectedFile]);

  function displayValue(raw: string): string {
    return raw === "" ? "(Blank)" : raw;
  }

  // Brand (case-insensitive) -> the vendor label(s) carrying it. A brand listed under two vendors shows both.
  const rows = useMemo(() => {
    const vendorsByBrand = new Map<string, string[]>();
    for (const group of vendorBrandGroups) {
      for (const brand of group.brands) {
        const key = brand.toLowerCase();
        vendorsByBrand.set(key, [...(vendorsByBrand.get(key) ?? []), group.vendorLabel]);
      }
    }
    return loadedRows.map((r) => ({ ...r, vendorLabels: (vendorsByBrand.get((r.brandRaw ?? "").trim().toLowerCase()) ?? []).join(", ") }));
  }, [loadedRows, vendorBrandGroups]);

  const activeBrandSet = useMemo(() => new Set(activeBrands.map((b) => b.trim().toLowerCase())), [activeBrands]);

  // Base filter, applied ahead of search/column-filter/sort so it composes
  // cleanly with the rest of the pipeline below instead of needing special-casing.
  const brandFiltered = useMemo(() => {
    if (!vendorBrandsOnly || activeBrandSet.size === 0) return rows;
    return rows.filter((r) => activeBrandSet.has((r.brandRaw ?? "").trim().toLowerCase()));
  }, [rows, vendorBrandsOnly, activeBrandSet]);

  const searched = useMemo(() => {
    if (!search) return brandFiltered;
    const needle = search.toLowerCase();
    return brandFiltered.filter(
      (r) =>
        (r.productCode ?? "").toLowerCase().includes(needle) ||
        (r.productName ?? "").toLowerCase().includes(needle) ||
        (r.gtinRaw ?? "").toLowerCase().includes(needle) ||
        (r.mpnRaw ?? "").toLowerCase().includes(needle),
    );
  }, [brandFiltered, search]);

  const filterableColumns = useMemo(() => COLUMNS.filter((c) => c.filterable !== false), []);

  const distinctValuesByColumn = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const col of filterableColumns) {
      const set = new Set<string>();
      for (const r of searched) set.add(displayValue(col.get(r)));
      map[col.key] = Array.from(set).sort((a, b) => a.localeCompare(b));
    }
    return map;
  }, [searched, filterableColumns]);

  // ---------- Saved views ----------

  const currentConfig = useMemo<CatalogViewConfig>(
    () => ({
      version: 1,
      hiddenColumns: [...hiddenColumns],
      columnOrder,
      columnWidths,
      columnFilters: Object.fromEntries(Object.entries(columnFilterValues).map(([k, v]) => [k, [...v]])),
      sortKey,
      sortDir,
      vendorBrandsOnly,
    }),
    [hiddenColumns, columnOrder, columnWidths, columnFilterValues, sortKey, sortDir, vendorBrandsOnly],
  );

  function findViewConfig(viewId: string): CatalogViewConfig | null {
    const fromViews = viewsPayload?.views.find((v) => v.id === viewId);
    if (fromViews) return fromViews.config;
    return viewsPayload?.builtins.find((b) => b.id === viewId)?.config ?? null;
  }

  const activeViewConfig = activeViewId !== null ? findViewConfig(activeViewId) : null;
  const viewModified = activeViewConfig !== null && canonicalConfig(currentConfig) !== canonicalConfig(activeViewConfig);

  /** Replaces columns, order, widths, filters, sort and the brand switch wholesale (never merges), and mirrors them to the same browser storage the page already uses. */
  function applyViewConfig(config: CatalogViewConfig, viewId: string | null) {
    const hidden = config.hiddenColumns.filter((k) => KNOWN_COLUMN_KEYS.has(k));
    const order = resolveColumnOrder(config.columnOrder);
    const widths = Object.fromEntries(Object.entries(config.columnWidths).filter(([k]) => KNOWN_COLUMN_KEYS.has(k)));
    const filters = Object.fromEntries(
      Object.entries(config.columnFilters)
        .filter(([k]) => KNOWN_COLUMN_KEYS.has(k))
        .map(([k, v]) => [k, new Set(v)]),
    );
    setHiddenColumns(new Set(hidden));
    setColumnOrder(order);
    setColumnWidths(widths);
    setColumnFilterValues(filters);
    setSortKey(config.sortKey !== null && KNOWN_COLUMN_KEYS.has(config.sortKey) ? config.sortKey : null);
    setSortDir(config.sortDir);
    setVendorBrandsOnly(config.vendorBrandsOnly);
    saveToStorage(HIDDEN_COLUMNS_KEY, hidden);
    saveToStorage(COLUMN_ORDER_KEY, order);
    saveToStorage(COLUMN_WIDTHS_KEY, widths);
    saveToStorage(VENDOR_BRANDS_ONLY_KEY, config.vendorBrandsOnly);
    setActiveViewId(viewId);
    saveToStorage(ACTIVE_VIEW_KEY, viewId);
  }

  function selectView(viewId: string | null) {
    setViewsError(null);
    if (viewId === null) {
      setActiveViewId(null);
      saveToStorage(ACTIVE_VIEW_KEY, null);
      return;
    }
    const config = findViewConfig(viewId);
    if (config) applyViewConfig(config, viewId);
  }

  function revertActiveView() {
    if (activeViewId !== null && activeViewConfig) applyViewConfig(activeViewConfig, activeViewId);
  }

  async function refreshViews(): Promise<CatalogViewsPayload> {
    const payload = await api.listCatalogViews();
    setViewsPayload(payload);
    return payload;
  }

  /** Runs a views server call with the busy flag and shows the server's message on failure; rethrows so a form can stay open. */
  async function runViewAction<T>(action: () => Promise<T>): Promise<T> {
    setViewsBusy(true);
    setViewsError(null);
    try {
      return await action();
    } catch (err) {
      console.error(err);
      setViewsError(err instanceof ApiRequestError ? err.body.message : "That didn't work. Please try again.");
      throw err;
    } finally {
      setViewsBusy(false);
    }
  }

  async function saveNewView(name: string, isShared: boolean) {
    await runViewAction(async () => {
      const created = await api.createCatalogView({ name, isShared, config: currentConfig });
      await refreshViews();
      setActiveViewId(created.id);
      saveToStorage(ACTIVE_VIEW_KEY, created.id);
    });
  }

  async function updateActiveView() {
    if (activeViewId === null) return;
    await runViewAction(async () => {
      await api.updateCatalogView(activeViewId, { config: currentConfig });
      await refreshViews();
    });
  }

  async function renameActiveView(name: string) {
    if (activeViewId === null) return;
    await runViewAction(async () => {
      await api.updateCatalogView(activeViewId, { name });
      await refreshViews();
    });
  }

  async function setActiveViewShared(isShared: boolean) {
    if (activeViewId === null) return;
    await runViewAction(async () => {
      await api.updateCatalogView(activeViewId, { isShared });
      await refreshViews();
    });
  }

  async function deleteActiveView() {
    if (activeViewId === null) return;
    const name = viewsPayload?.views.find((v) => v.id === activeViewId)?.name ?? "this view";
    if (!window.confirm(`Delete "${name}"? This can't be undone. Your current columns and filters stay as they are.`)) return;
    await runViewAction(async () => {
      await api.deleteCatalogView(activeViewId);
      await refreshViews();
      setActiveViewId(null);
      saveToStorage(ACTIVE_VIEW_KEY, null);
    });
  }

  async function setViewDefault(scope: "personal" | "team", viewId: string | null) {
    await runViewAction(async () => {
      await api.setCatalogViewDefault(scope, viewId);
      await refreshViews();
    });
  }

  // On first load, open the person's own default view, else the team default; with neither, keep whatever this browser already had.
  useEffect(() => {
    api
      .getFeatures()
      .then(setFeatures)
      .catch(() => setFeatures({ catalogViews: false, autopilot: false }));
  }, []);

  const initialViewApplied = useRef(false);
  useEffect(() => {
    if (!viewsEnabled) return;
    api
      .listCatalogViews()
      .then((payload) => {
        setViewsPayload(payload);
        if (initialViewApplied.current) return;
        initialViewApplied.current = true;
        const defaultId = payload.defaults.personal ?? payload.defaults.team;
        const defaultConfig = defaultId
          ? (payload.views.find((v) => v.id === defaultId)?.config ?? payload.builtins.find((b) => b.id === defaultId)?.config ?? null)
          : null;
        if (defaultId && defaultConfig) {
          applyViewConfig(defaultConfig, defaultId);
        } else {
          // No default: just forget a remembered view that no longer exists (deleted, or unshared by its owner).
          setActiveViewId((current) =>
            current !== null && (payload.views.some((v) => v.id === current) || payload.builtins.some((b) => b.id === current)) ? current : null,
          );
        }
      })
      .catch(() => setViewsPayload({ views: [], builtins: [], defaults: { personal: null, team: null } }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewsEnabled]);

  // A view can filter on values this file doesn't have (a renamed vendor, a product that was removed). Say so instead of silently showing an empty table.
  const staleViewFilterCount = useMemo(() => {
    if (!activeViewConfig || loading || loadedRows.length === 0) return 0;
    const entries = Object.entries(activeViewConfig.columnFilters).filter(([k]) => KNOWN_COLUMN_KEYS.has(k));
    if (entries.length === 0) return 0;
    let missing = 0;
    for (const [colKey, savedValues] of entries) {
      const col = COLUMNS.find((c) => c.key === colKey);
      if (!col) continue;
      const present = new Set(brandFiltered.map((r) => displayValue(col.get(r))));
      missing += savedValues.filter((v) => !present.has(v)).length;
    }
    return missing;
  }, [activeViewConfig, loading, loadedRows.length, brandFiltered]);

  // One readable line per active column filter, so a view that hides rows says exactly how.
  const filterSummary = Object.entries(columnFilterValues).map(([colKey, selected]) => {
    const label = COLUMNS.find((c) => c.key === colKey)?.label ?? colKey;
    const total = distinctValuesByColumn[colKey]?.length ?? 0;
    const values = [...selected].sort((a, b) => a.localeCompare(b));
    if (values.length === 0) return `${label}: nothing selected`;
    if (values.length <= 3) return `${label}: ${values.join(", ")}`;
    return `${label}: ${values.length} of ${total} values`;
  });
  const sortSummary = sortKey ? `${COLUMNS.find((c) => c.key === sortKey)?.label ?? sortKey} ${sortDir === "asc" ? "(A to Z)" : "(Z to A)"}` : null;

  /** Exports exactly what the table shows: the visible columns in their current order, and every row that survives the search, brand switch, column filters and sort. */
  function exportViewAsCsv() {
    const headers = visibleColumns.map((c) => c.label);
    const data = displayedRows.map((r) => visibleColumns.map((c) => c.get(r)));
    const snapshotName = files.find((f) => f.id === selectedFile)?.originalFilename.replace(/\.[^.]+$/, "") ?? "miva-catalog";
    downloadTextFile(`${snapshotName}-view.csv`, buildCsv(headers, data));
  }

  function effectiveSelectedFor(colKey: string): Set<string> {
    return columnFilterValues[colKey] ?? new Set(distinctValuesByColumn[colKey] ?? []);
  }

  function toggleValue(colKey: string, value: string) {
    setColumnFilterValues((prev) => {
      const current = new Set(prev[colKey] ?? distinctValuesByColumn[colKey] ?? []);
      if (current.has(value)) current.delete(value);
      else current.add(value);
      const next = { ...prev };
      const allValues = distinctValuesByColumn[colKey] ?? [];
      if (current.size === allValues.length) delete next[colKey];
      else next[colKey] = current;
      return next;
    });
  }

  function selectAllColumn(colKey: string) {
    setColumnFilterValues((prev) => {
      const next = { ...prev };
      delete next[colKey];
      return next;
    });
  }

  function deselectAllColumn(colKey: string) {
    setColumnFilterValues((prev) => ({ ...prev, [colKey]: new Set() }));
  }

  function toggleSort(key: string) {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortKey(null);
      setSortDir("asc");
    }
  }

  function toggleColumnVisibility(key: string) {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveToStorage(HIDDEN_COLUMNS_KEY, [...next]);
      return next;
    });
  }

  function moveColumn(draggedKey: string, targetKey: string) {
    if (draggedKey === targetKey) return;
    setColumnOrder((prev) => {
      const next = prev.filter((k) => k !== draggedKey);
      const targetIndex = next.indexOf(targetKey);
      next.splice(targetIndex, 0, draggedKey);
      saveToStorage(COLUMN_ORDER_KEY, next);
      return next;
    });
  }

  function resetColumnOrder() {
    setColumnOrder(DEFAULT_COLUMN_ORDER);
    saveToStorage(COLUMN_ORDER_KEY, DEFAULT_COLUMN_ORDER);
  }

  function widthFor(key: string, fallback: number): number {
    return columnWidths[key] ?? fallback;
  }

  function startResize(e: React.MouseEvent, key: string, currentWidth: number) {
    e.preventDefault();
    resizing.current = { key, startX: e.clientX, startWidth: currentWidth };
    function onMove(ev: MouseEvent) {
      if (!resizing.current) return;
      const delta = ev.clientX - resizing.current.startX;
      const newWidth = Math.max(40, resizing.current.startWidth + delta);
      setColumnWidths((prev) => ({ ...prev, [resizing.current!.key]: newWidth }));
    }
    function onUp() {
      if (resizing.current) {
        setColumnWidths((prev) => {
          saveToStorage(COLUMN_WIDTHS_KEY, prev);
          return prev;
        });
      }
      resizing.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }

  useEffect(() => {
    if (!openFilterColumn && !columnsMenuOpen) return;
    function handleClick(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (openFilterColumn && !target.closest(".col-filter-wrap")) setOpenFilterColumn(null);
      if (columnsMenuOpen && !target.closest(".columns-menu-wrap")) setColumnsMenuOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [openFilterColumn, columnsMenuOpen]);

  const displayedRows = useMemo(() => {
    let result = searched;
    for (const col of filterableColumns) {
      const allowed = columnFilterValues[col.key];
      if (allowed) result = result.filter((r) => allowed.has(displayValue(col.get(r))));
    }
    if (sortKey) {
      const col = COLUMNS.find((c) => c.key === sortKey);
      if (col) {
        result = [...result].sort((a, b) => {
          const av = col.get(a);
          const bv = col.get(b);
          const an = Number(av);
          const bn = Number(bv);
          const bothNumeric = av !== "" && bv !== "" && !Number.isNaN(an) && !Number.isNaN(bn);
          const cmp = bothNumeric ? an - bn : av.localeCompare(bv);
          return sortDir === "asc" ? cmp : -cmp;
        });
      }
    }
    return result;
  }, [searched, columnFilterValues, sortKey, sortDir, filterableColumns]);

  const hasColumnFilters = Object.keys(columnFilterValues).length > 0;
  const orderedColumns = useMemo(
    () => columnOrder.map((key) => COLUMNS.find((c) => c.key === key)).filter((c): c is ColumnDef => Boolean(c)),
    [columnOrder],
  );
  const visibleColumns = orderedColumns.filter((c) => !hiddenColumns.has(c.key));

  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(
    displayedRows.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  );
  const windowedRows = displayedRows.slice(startIndex, endIndex);
  const topSpacerHeight = startIndex * ROW_HEIGHT;
  const bottomSpacerHeight = (displayedRows.length - endIndex) * ROW_HEIGHT;

  return (
    <div>
      <div className="page-header">
        <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Layers size={24} strokeWidth={2.25} /> Miva Catalog
        </h2>
        <InstructionsCard
          pageKey="catalog"
          description="A read-only browser for a Miva catalog snapshot -- the same kind of file used as the 'Miva Catalog Data' input on Home, but here purely for inspecting what's currently in Miva. Each snapshot is a point-in-time export; pull a fresh one below instead of trusting an old one if you need the current state."
          steps={[
            "Pick a snapshot from the dropdown, or click Pull latest catalog to fetch the current one from Miva.",
            "Search by product code, name, GTIN, or MPN, or use the funnel on any column header to filter its values.",
            "Click a column header to sort, drag its right edge to resize, drag its label to reorder it, and use Columns to show/hide columns or reset their order.",
          ]}
        />
      </div>
      {error && <ErrorBanner message={error} />}
      {pullMessage && <p style={{ fontSize: 13, color: "var(--muted)" }}>{pullMessage}</p>}

      <div className="card" ref={cardRef}>
        {viewsEnabled && (
        <CatalogViewsBar
          payload={viewsPayload}
          activeViewId={activeViewId}
          modified={viewModified}
          isAdmin={isAdmin}
          busy={viewsBusy}
          error={viewsError}
          onSelect={selectView}
          onSaveNew={saveNewView}
          onUpdate={updateActiveView}
          onRevert={revertActiveView}
          onRename={renameActiveView}
          onSetShared={setActiveViewShared}
          onDelete={deleteActiveView}
          onSetDefault={setViewDefault}
        />
        )}
        <div className="toolbar" style={{ flexWrap: "wrap" }}>
          <label>
            Snapshot:{" "}
            <select value={selectedFile} onChange={(e) => setSelectedFile(e.target.value)} style={{ maxWidth: 320 }}>
              <option value="">Select a snapshot...</option>
              {visibleFiles.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.originalFilename} ({f.rowCount} rows, {formatEastern(f.uploadedAt)}
                  {f.sourceSite ? ` · ${f.sourceSite === "live" ? "Live" : "Dev"}` : ""}{f.uploadedByLabel ? ` · ${f.uploadedByLabel}` : ""})
                </option>
              ))}
            </select>
          </label>
          {mivaApiConfigured && (
            <button
              className="charcoal"
              onClick={pullLatest}
              disabled={pulling}
              style={{ marginLeft: 16, whiteSpace: "nowrap", flex: "none" }}
            >
              <Download size={16} /> {pulling ? "Pulling..." : "Pull latest catalog"}
            </button>
          )}
          <div className="search-input" style={{ marginLeft: 16 }}>
            <Search size={14} />
            <input
              type="text"
              placeholder="Search product code / name / GTIN / MPN"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <label
            style={{ marginLeft: 16, display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
            title="When on, only shows products whose brand matches one of your active vendors' configured brands (Settings > Manage Vendors). Turn off to see the full Miva catalog."
          >
            <input type="checkbox" checked={vendorBrandsOnly} onChange={toggleVendorBrandsOnly} />
            Vendor brands only
          </label>
          <div className="columns-menu-wrap" style={{ position: "relative", marginLeft: 16 }}>
            <button onClick={() => setColumnsMenuOpen((v) => !v)}>
              <Columns size={16} /> Columns
            </button>
            {columnsMenuOpen && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  left: 0,
                  background: "white",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
                  padding: 8,
                  width: 200,
                  zIndex: 20,
                  maxHeight: 320,
                  overflow: "auto",
                }}
              >
                {orderedColumns.map((col) => (
                  <label key={col.key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, padding: "3px 0" }}>
                    <input
                      type="checkbox"
                      checked={!hiddenColumns.has(col.key)}
                      onChange={() => toggleColumnVisibility(col.key)}
                    />
                    {col.label}
                  </label>
                ))}
                <div style={{ borderTop: "1px solid var(--border)", marginTop: 6, paddingTop: 6 }}>
                  <button style={{ width: "100%", fontSize: 12 }} onClick={resetColumnOrder}>
                    Reset column order
                  </button>
                </div>
              </div>
            )}
          </div>
          <button
            style={{ marginLeft: 8, whiteSpace: "nowrap" }}
            disabled={loading || displayedRows.length === 0}
            onClick={exportViewAsCsv}
            title="Download a CSV of what the table shows right now: the visible columns, in their current order, for every row that passes your search and filters."
          >
            <Download size={16} /> Export view (CSV)
          </button>
          {selectedFile && (
            <a
              href={api.nonDropshipReportUrl(selectedFile)}
              style={{ marginLeft: 8, whiteSpace: "nowrap", fontSize: 13 }}
              title="Download an Excel report of every product the hub does not manage (blank Dropship Inventory Mgmt), with its current stock status: an Active tab, an Inactive tab and a Notes tab. Variants are listed under their parent. Ignores your search and filters."
            >
              Non-dropship report (Excel)
            </a>
          )}
          {selectedFile && (
            <a
              href={api.downloadFileUrl(selectedFile)}
              style={{ marginLeft: 8, whiteSpace: "nowrap", fontSize: 13 }}
              title="Download the whole saved snapshot file exactly as it was pulled or uploaded: every row and every Miva column, ignoring filters."
            >
              Download full snapshot
            </a>
          )}
          <span style={{ marginLeft: "auto", color: "var(--muted)", whiteSpace: "nowrap" }}>
            {loading ? "Loading..." : `Showing ${displayedRows.length} of ${rows.length} product${rows.length === 1 ? "" : "s"}`}
            {hasColumnFilters && (
              <>
                {" "}
                ·{" "}
                <button style={{ padding: "2px 8px" }} onClick={() => setColumnFilterValues({})}>
                  Clear column filters
                </button>
              </>
            )}
          </span>
        </div>

        {(filterSummary.length > 0 || sortSummary || staleViewFilterCount > 0) && (
          <div style={{ fontSize: 12, color: "var(--muted)", margin: "4px 0 8px", display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
            {filterSummary.length > 0 && (
              <span>
                <strong>Filtered by</strong> {filterSummary.join("  |  ")}
              </span>
            )}
            {sortSummary && (
              <span>
                <strong>Sorted by</strong> {sortSummary}
              </span>
            )}
            {staleViewFilterCount > 0 && (
              <span style={{ color: "#b45309" }}>
                {staleViewFilterCount} value{staleViewFilterCount === 1 ? "" : "s"} saved in this view {staleViewFilterCount === 1 ? "isn't" : "aren't"} in this snapshot, so those rows can't show.
              </span>
            )}
          </div>
        )}

        <div
          className="table-scroll"
          ref={scrollRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          style={{ height: containerHeight, maxHeight: containerHeight }}
        >
          <table style={{ tableLayout: "fixed" }}>
            <colgroup>
              {visibleColumns.map((col) => (
                <col key={col.key} style={{ width: widthFor(col.key, col.defaultWidth) }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {visibleColumns.map((col) => {
                  const active = Boolean(columnFilterValues[col.key]);
                  const allValues = distinctValuesByColumn[col.key] ?? [];
                  const selectedSet = effectiveSelectedFor(col.key);
                  const visibleValues = popoverSearch
                    ? allValues.filter((v) => v.toLowerCase().includes(popoverSearch.toLowerCase()))
                    : allValues;
                  const shownValues = visibleValues.slice(0, MAX_FILTER_VALUES_SHOWN);
                  const truncatedCount = visibleValues.length - shownValues.length;
                  return (
                    <th
                      key={col.key}
                      style={{
                        zIndex: 2,
                        position: "sticky",
                        top: 0,
                        // Clipped so a long label ellipsizes instead of
                        // overflowing into the next column -- but that same
                        // clipping was hiding the filter popover below it,
                        // which is what made every filter dropdown (not just
                        // high-cardinality ones) look like it wasn't opening.
                        // Let it escape while this column's popover is open.
                        overflow: openFilterColumn === col.key ? "visible" : "hidden",
                        boxShadow: dragOverColumnKey === col.key ? "inset 2px 0 0 var(--blue)" : undefined,
                      }}
                      onDragOver={(e) => {
                        if (!draggedColumnKey) return;
                        e.preventDefault();
                        if (dragOverColumnKey !== col.key) setDragOverColumnKey(col.key);
                      }}
                      onDragLeave={() => {
                        if (dragOverColumnKey === col.key) setDragOverColumnKey(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (draggedColumnKey) moveColumn(draggedColumnKey, col.key);
                        setDraggedColumnKey(null);
                        setDragOverColumnKey(null);
                      }}
                    >
                      <div className="col-filter-wrap" style={{ position: "relative", display: "flex", alignItems: "center", gap: 4 }}>
                        <span
                          onClick={() => toggleSort(col.key)}
                          title={col.title}
                          draggable
                          onDragStart={(e) => {
                            setDraggedColumnKey(col.key);
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          onDragEnd={() => {
                            setDraggedColumnKey(null);
                            setDragOverColumnKey(null);
                          }}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            cursor: "grab",
                            userSelect: "none",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {col.label}
                          {sortKey === col.key && (sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                        </span>
                        {col.filterable !== false && (
                          <button
                            onClick={() => {
                              setOpenFilterColumn(openFilterColumn === col.key ? null : col.key);
                              setPopoverSearch("");
                            }}
                            title="Filter values"
                            style={{
                              marginLeft: "auto",
                              padding: "0 4px",
                              fontSize: 11,
                              fontWeight: "normal",
                              background: active ? "var(--brand-soft)" : "transparent",
                              borderColor: active ? "var(--blue)" : undefined,
                            }}
                          >
                            <ChevronDown size={12} />
                          </button>
                        )}
                        {openFilterColumn === col.key && (
                          <div
                            style={{
                              position: "absolute",
                              top: "100%",
                              left: 0,
                              background: "white",
                              border: "1px solid var(--border)",
                              borderRadius: 6,
                              boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
                              padding: 8,
                              width: 220,
                              zIndex: 10,
                              fontWeight: "normal",
                              cursor: "default",
                              textTransform: "none",
                            }}
                          >
                            <input
                              type="text"
                              value={popoverSearch}
                              onChange={(e) => setPopoverSearch(e.target.value)}
                              placeholder="Search values..."
                              style={{ width: "100%", fontSize: 12, padding: "3px 5px", marginBottom: 6 }}
                            />
                            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                              <button style={{ padding: "1px 6px", fontSize: 11 }} onClick={() => selectAllColumn(col.key)}>
                                Select all
                              </button>
                              <button style={{ padding: "1px 6px", fontSize: 11 }} onClick={() => deselectAllColumn(col.key)}>
                                Deselect all
                              </button>
                            </div>
                            <div style={{ maxHeight: 200, overflow: "auto", borderTop: "1px solid var(--border)", paddingTop: 4 }}>
                              {visibleValues.length === 0 && (
                                <div style={{ fontSize: 12, color: "var(--muted-2)", padding: "4px 0" }}>No values</div>
                              )}
                              {shownValues.map((val) => (
                                <label key={val} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, padding: "2px 0" }}>
                                  <input type="checkbox" checked={selectedSet.has(val)} onChange={() => toggleValue(col.key, val)} />
                                  {val}
                                </label>
                              ))}
                              {truncatedCount > 0 && (
                                <div style={{ fontSize: 11, color: "var(--muted-2)", padding: "4px 0 0", fontStyle: "italic" }}>
                                  +{truncatedCount} more -- type above to narrow down
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                      <div
                        onMouseDown={(e) => startResize(e, col.key, widthFor(col.key, col.defaultWidth))}
                        style={{
                          position: "absolute",
                          top: 0,
                          right: 0,
                          bottom: 0,
                          width: 6,
                          cursor: "col-resize",
                          userSelect: "none",
                        }}
                      />
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {topSpacerHeight > 0 && (
                <tr style={{ height: topSpacerHeight }}>
                  <td colSpan={visibleColumns.length} style={{ padding: 0, border: "none" }} />
                </tr>
              )}
              {windowedRows.map((r) => (
                <tr key={r.sourceRowNumber} style={{ height: ROW_HEIGHT }}>
                  {visibleColumns.map((col) => (
                    <td key={col.key} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {col.render ? col.render(r) : col.get(r) || "-"}
                    </td>
                  ))}
                </tr>
              ))}
              {bottomSpacerHeight > 0 && (
                <tr style={{ height: bottomSpacerHeight }}>
                  <td colSpan={visibleColumns.length} style={{ padding: 0, border: "none" }} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
