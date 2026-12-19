import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, Link, useSearchParams } from "react-router-dom";
import { CheckCheck, Check, FileOutput, Download, Search, Undo2, ChevronDown, ArrowUp, ArrowDown, ChevronRight, ChevronUp } from "lucide-react";
import {
  api,
  type RunRecord,
  type RunSummary,
  type ReviewRowView,
  type StandingApproval,
  type ManagedValuesView,
  type BatchRecord,
  type VendorSummary,
} from "../api";
import { InstructionsCard } from "../components/InstructionsCard";
import { useAuth } from "../AuthContext";
import { ErrorBanner } from "../components/ErrorBanner";
import { InfoBanner } from "../components/InfoBanner";
import { importStatusPillClass, runStatusPillClass, IMPORT_STATUS_TOOLTIPS, RUN_STATUS_TOOLTIPS, formatEastern } from "../lib/format";
import { friendlyError } from "../lib/errors";

const REVIEW_CLASS_FILTERS = ["CLEAN", "WARNING", "BLOCKED", "UNCHANGED"];
const DEFAULT_REVIEW_CLASS_FILTER = ["CLEAN", "WARNING"];
const REVIEW_CLASS_TOOLTIPS: Record<string, string> = {
  CLEAN: "No issues -- can be approved directly.",
  WARNING: "Unusual data -- review before approving.",
  BLOCKED: "Has a data problem and can't be approved (see Warnings/Blockers) -- contact an admin.",
  UNCHANGED: "Nothing to update -- no action needed.",
};

/** Filter-only grouping: "Approved" represents both underlying decision
 * statuses (APPROVED and APPROVED_WARNING_ACK) together -- see loadRows'
 * expansion of this into both query values. The distinction between a
 * plain approval and a warning-acknowledged one still shows per row in the
 * Decision column; it's just not useful as its own top-level filter. */
const DECISION_FILTERS = ["PENDING", "APPROVED", "REJECTED"];
const DECISION_TOOLTIPS: Record<string, string> = {
  PENDING: "No decision made yet.",
  APPROVED: "Approved -- includes both a plain approval (no warnings) and one approved after acknowledging a warning (shown as \"Approved (ack)\" in the Decision column).",
  REJECTED: "Marked not to be included in a generated batch.",
};

/** Mirrors packages/shared/src/reports.ts's VENDOR_EXCEPTION_CATEGORIES keys/labels -- kept in sync by hand since the label text (plain language, not code names) belongs in the UI layer, not the shared row-shaping logic. */
const VENDOR_EXCEPTION_CATEGORY_LABELS: Record<string, string> = {
  DUPLICATE_IDENTIFIER: "Duplicate UPC/SKU in vendor file",
  MISSING_OR_INVALID_IDENTIFIER: "Missing or invalid identifier",
  MISSING_OR_INVALID_QUANTITY: "Missing or invalid quantity",
  MISSING_FROM_VENDOR_FILE: "Missing from vendor file (possible discontinuation)",
  DATA_WARNINGS: "Data warnings (mismatched totals, date conflicts)",
  MIVA_STATUS_WARNINGS: "Miva status warnings (already NLA, not tracked, parent inactive)",
  PRODUCT_PHASE_WARNINGS: "Unrecognized product phase",
  UNMATCHED_IN_MIVA: "Unmatched -- UPC not found in Miva",
};
const VENDOR_EXCEPTION_DEFAULT_CATEGORIES = [
  "DUPLICATE_IDENTIFIER",
  "MISSING_OR_INVALID_IDENTIFIER",
  "MISSING_OR_INVALID_QUANTITY",
  "MISSING_FROM_VENDOR_FILE",
  "DATA_WARNINGS",
  "MIVA_STATUS_WARNINGS",
  "PRODUCT_PHASE_WARNINGS",
];

/** ruleId is always "<vendorKey>-inventory-v1" (see runPipeline.ts's ruleIdFor) -- strips that fixed suffix to recover the vendorKey for a vendor label lookup. Duplicated from RunHistoryPage.tsx's identical helper since it's a one-liner and pulling in a shared module for it isn't worth the indirection. */
function vendorKeyFromRuleId(ruleId: string): string {
  return ruleId.replace(/-inventory-v1$/, "");
}

function pillClass(value: string): string {
  return value.toLowerCase().replace("approved_warning_ack", "approved");
}

interface ColumnDef {
  key: string;
  label: string;
  get: (v: ReviewRowView) => string;
  title?: string;
}

const CLASS_TOOLTIP =
  "CLEAN: no issues, can be approved directly. WARNING: unusual data -- review before approving. BLOCKED: has a data problem and can't be approved (see Warnings/Blockers) -- contact an admin. UNCHANGED: nothing to update, no action needed.";

/** Friendly label for a row's matchOutcome, matching the wording already used by the filter checkboxes/stat tiles above the table -- the raw "MISSING - REVIEW REQUIRED" enum string never appears to the user. "Miva only" (not "NLA") deliberately: "NLA" is reserved for the literal value of Miva's DROPSHIP_INVENTORY_MANAGEMENT field (see MIVA_CURRENTLY_NLA) -- using it here too was a real, confusing double meaning. Matches the identical wording Legacy Comparison already uses for this same concept (AuditsReviewsPage.tsx's rowOrigin()). */
const MATCH_OUTCOME_LABELS: Record<string, string> = {
  MATCHED: "Matched",
  "MISSING - REVIEW REQUIRED": "Miva only",
  "IN MIVA - NOT TRACKED": "Not tracked",
  "SAME UPC - OTHER SKU MATCHED": "Same UPC, other SKU",
};

/** One-line detail for a row in a same-UPC SKU group (VENDOR_SKU_REPLACED), shown under its warning pills. */
function skuSiblingsText(info: NonNullable<ReviewRowView["row"]["skuSiblings"]>): string {
  const others = info.siblings.map((s) => `${s.sku} (qty ${s.totalQtyRaw ?? "?"})`).join(", ");
  return `This SKU: ${info.rowSku ?? "-"} · Miva MPN: ${info.mivaMpn ?? "(blank)"} · Same UPC also on: ${others}`;
}

const SUMMARY_EXPANDED_KEY = "cw-run-review-summary-expanded";

const REMEMBER_TOOLTIP =
  "Tick, then click Acknowledge & approve: this warning is approved now and in every future run, for as long as the products, their SKUs/UPCs and the warnings stay exactly the same. If anything about them changes, the row comes back for review. It approves the warning, not the values: quantities and statuses are still recalculated every run. Revoke it any time in Manage Vendors > Standing approvals.";
const STANDING_APPROVAL_TOOLTIP =
  "Approved automatically: a final approver approved this same warning for future runs, and nothing about these products has changed since. Reset to pending or reject it like any other row; revoke the standing approval in Manage Vendors.";

function standingApprovalLabel(a: StandingApproval | undefined): string {
  if (!a) return "Auto-approved (standing approval)";
  const date = new Date(a.createdAt).toLocaleDateString("en-US", { month: "numeric", day: "numeric", year: "2-digit" });
  return `Auto-approved (standing approval by ${a.createdByName ?? "final approver"}, ${date})${a.revokedAt ? ", since revoked" : ""}`;
}

const SKU_SIBLINGS_TOOLTIP =
  "The vendor's file lists this UPC under more than one SKU, usually a SKU that was replaced while the old one is still listed. The hub matches whichever SKU equals Miva's MPN and warns every time, because it can't tell which SKU is current. Check the SKUs and quantities, and update Miva's MPN if it's on the old one. 'Export Miva MPN updates' lists every one of these.";

const SHARED_KEY_TOOLTIP =
  "One vendor row matched several Miva products (Manage Vendors > Shared SKU / UPC across products > Update all). Every product gets its own row with the same quantity. A product whose Miva values already equal the proposed ones resolves to UNCHANGED, so only the products that actually differ need approving.";

/** The three matchOutcomes that are actually anchored to a Miva catalog product -- everything else (BLOCKED IDENTIFIER, UNMATCHED - BRAND ELIGIBILITY UNKNOWN, etc.) is about the vendor's own file, not Miva's catalog. "Show all Miva products" scopes to exactly these. */
const MIVA_ANCHORED_OUTCOMES = ["MATCHED", "MISSING - REVIEW REQUIRED", "IN MIVA - NOT TRACKED", "SAME UPC - OTHER SKU MATCHED"];

const ITEM_NO_TOOLTIP =
  "For a Matched row, the vendor file's own Item No. For a Miva only row (no vendor file counterpart), this is blank -- Miva doesn't have an equivalent field.";
const UPC_SKU_TOOLTIP =
  "For a Matched row, the vendor file's own identifier. For a Miva only row (no vendor file counterpart), this is Miva's own identifier instead -- GTIN for a barcode-matched vendor, MPN for a SKU-matched one, so it won't always literally be a UPC despite the column name. See the Outcome column to tell which case you're looking at.";

const BASE_COLUMNS: ColumnDef[] = [
  { key: "productCode", label: "Product code", get: (v) => v.row.productCode ?? "" },
  { key: "itemNo", label: "Item No", get: (v) => v.row.itemNo ?? "", title: ITEM_NO_TOOLTIP },
  { key: "upc", label: "UPC / SKU", get: (v) => v.row.rawUpc ?? "", title: UPC_SKU_TOOLTIP },
  {
    key: "outcome",
    label: "Outcome",
    get: (v) => MATCH_OUTCOME_LABELS[v.row.matchOutcome] ?? v.row.matchOutcome,
    title:
      "Matched: present in both the vendor file and Miva. Miva only: a Miva product not referenced by any vendor file row this run (possible discontinuation candidate).",
  },
  { key: "class", label: "Class", get: (v) => v.row.reviewClass, title: CLASS_TOOLTIP },
  { key: "warnings", label: "Warnings/Blockers", get: (v) => [...v.row.warningCodes, ...v.row.blockerCodes].join(", ") },
  { key: "qty", label: "Qty", get: (v) => v.row.totalQtyRaw ?? "" },
  { key: "currentStatus", label: "Current status", get: (v) => v.row.current.simpleInventory ?? "" },
  { key: "proposedStatus", label: "Proposed status", get: (v) => v.row.proposed.simpleInventory ?? "" },
  { key: "proposedRestock", label: "Proposed restock", get: (v) => v.row.proposed.restockMessage ?? "" },
  { key: "decision", label: "Decision", get: (v) => v.decision.status },
];

/** All six fields the rule engine actually manages -- the review table only ever shows simpleInventory ("status") and restockMessage by default; the other four (availability/dataFeed/shoppingFeed/dsInvMgt) can differ and drive "changed" without appearing in those two columns at all. */
const MANAGED_FIELD_LABELS: Record<string, string> = {
  simpleInventory: "Status",
  availability: "Availability",
  restockMessage: "Restock",
  dataFeed: "Datafeed",
  shoppingFeed: "Shopping feed",
  dsInvMgt: "Dropship Inventory Management",
};

const CHANGED_FIELDS_TOOLTIP =
  "Miva product fields this rule manages, beyond Status/Restock (shown as their own columns above): Availability, Datafeed, Shopping feed, and Dropship Inventory Management. See Miva's own product settings for what each controls.";

function diffFields(current: ManagedValuesView, proposed: ManagedValuesView): string[] {
  return Object.keys(MANAGED_FIELD_LABELS).filter((field) => {
    const key = field as keyof ManagedValuesView;
    return (current[key] ?? "").trim() !== (proposed[key] ?? "").trim();
  });
}

const PRODUCT_PHASE_COLUMN: ColumnDef = {
  key: "productPhase",
  label: "Product phase",
  title: "The vendor file's own lifecycle status for this product (for example Active, End of Life, or Discontinued). End of Life and Discontinued products with low quantity are proposed as NLA.",
  get: (v) => v.row.productPhase ?? "",
};

const CHANGED_FIELDS_COLUMN: ColumnDef = {
  key: "changedFields",
  label: "Changed fields",
  title: CHANGED_FIELDS_TOOLTIP,
  get: (v) => diffFields(v.row.current, v.row.proposed)
    .map((f) => MANAGED_FIELD_LABELS[f])
    .join(", "),
};

/** Comma-separated query param -> the subset of `allowed` it names, case-insensitive. Unknown/malformed values are dropped rather than throwing, so a hand-edited or stale link degrades to "no filter" instead of breaking the page. */
function filterFromQueryParam(value: string | null, allowed: readonly string[]): string[] | null {
  if (!value) return null;
  const requested = value.split(",").map((v) => v.trim().toUpperCase());
  const matched = allowed.filter((a) => requested.includes(a));
  return matched.length > 0 ? matched : null;
}

export default function RunReviewPage() {
  const { runId } = useParams<{ runId: string }>();
  // Lets an external link (e.g. the batch push/rollback email's "Clean" /
  // "Warning" / "Skipped" links) deep-link straight into a pre-filtered
  // view -- read once on first render only, same as a bookmarked URL; the
  // filter checkboxes below are the ongoing source of truth after that; they
  // don't keep writing back to the URL as the admin keeps adjusting them.
  const [initialSearchParams] = useSearchParams();
  const [run, setRun] = useState<RunRecord | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [runBatches, setRunBatches] = useState<BatchRecord[]>([]);
  const [vendors, setVendors] = useState<VendorSummary[]>([]);
  const [rows, setRows] = useState<ReviewRowView[]>([]);
  // Defaults to CLEAN+WARNING -- every CLEAN/WARNING row is `changed: true`
  // and every BLOCKED/UNCHANGED row is `changed: false` (verified directly
  // in reconcile.ts), so this single set of checkboxes replaces what used
  // to be two overlapping controls (review class + a separate "changed
  // only" toggle) without losing any filtering capability.
  const [reviewClassFilter, setReviewClassFilter] = useState<string[]>(
    () => filterFromQueryParam(initialSearchParams.get("reviewClass"), REVIEW_CLASS_FILTERS) ?? DEFAULT_REVIEW_CLASS_FILTER,
  );
  const [decisionFilter, setDecisionFilter] = useState<string[]>(
    () => filterFromQueryParam(initialSearchParams.get("decisionStatus"), DECISION_FILTERS) ?? [],
  );
  const [matchOutcomeFilter, setMatchOutcomeFilter] = useState<string[]>([]);
  const [highlightDiff, setHighlightDiff] = useState(false);
  const [showAllBrand, setShowAllBrand] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [columnFilterValues, setColumnFilterValues] = useState<Record<string, Set<string>>>({});
  const [openFilterColumn, setOpenFilterColumn] = useState<string | null>(null);
  const [popoverSearch, setPopoverSearch] = useState("");
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { user: currentUser } = useAuth();
  // Rows whose "Remember for future runs" box is ticked (final approvers only).
  const [rememberIds, setRememberIds] = useState<Set<string>>(new Set());
  const [standingApprovals, setStandingApprovals] = useState<Map<string, StandingApproval>>(new Map());
  // Rows a standing approval already approved need no attention, so they're hidden unless asked for.
  const [showAutoApproved, setShowAutoApproved] = useState(false);
  // Summary tiles show by default (Cale keeps them open); anyone can collapse them to one line, remembered per browser.
  const [summaryExpanded, setSummaryExpanded] = useState(() => {
    try {
      return localStorage.getItem(SUMMARY_EXPANDED_KEY) !== "0";
    } catch {
      return true;
    }
  });
  function toggleSummary() {
    setSummaryExpanded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SUMMARY_EXPANDED_KEY, next ? "1" : "0");
      } catch {
        // convenience only
      }
      return next;
    });
  }
  const [vendorReportMenuOpen, setVendorReportMenuOpen] = useState(false);
  const [vendorReportCategories, setVendorReportCategories] = useState<string[]>(VENDOR_EXCEPTION_DEFAULT_CATEGORIES);
  const [vendorReportAll, setVendorReportAll] = useState(false);
  const [vendorReportFormat, setVendorReportFormat] = useState<"csv" | "xlsx">("xlsx");

  // Fills the rest of the viewport below the table instead of a fixed
  // maxHeight, so it adapts to the monitor size and to whatever's above it
  // changing height -- same technique as Run History's tables, the Miva
  // Catalog table, and the Activity Log table.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [tableHeight, setTableHeight] = useState(400);

  useEffect(() => {
    const el = scrollRef.current;
    // Before `run` loads, the component returns its "Loading..." fallback
    // below, so `el` isn't attached yet on that first pass -- re-running
    // this effect once run/summary/runBatches arrive (any of which change
    // the content above the table) re-attaches it and recomputes against
    // the real layout, instead of leaving tableHeight stuck at its initial
    // default forever.
    if (!el) return;
    function recompute() {
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      // 54px = the enclosing .card's own bottom padding + margin (16 + 14) plus .main's bottom padding (24).
      setTableHeight(Math.max(200, window.innerHeight - top - 54));
    }
    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(document.body);
    window.addEventListener("resize", recompute);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", recompute);
    };
  }, [run, summary, runBatches, highlightDiff, summaryExpanded]);

  // Product phase is vendor-specific (today only Gobi's file has one), so the column only
  // appears when at least one row in this run actually carries a phase.
  const hasProductPhase = useMemo(() => rows.some((r) => !!r.row.productPhase), [rows]);

  const columns = useMemo(() => {
    const cols = [...BASE_COLUMNS];
    const decisionIndex = () => cols.findIndex((c) => c.key === "decision");
    if (hasProductPhase) cols.splice(decisionIndex(), 0, PRODUCT_PHASE_COLUMN);
    if (highlightDiff) cols.splice(decisionIndex(), 0, CHANGED_FIELDS_COLUMN);
    return cols;
  }, [highlightDiff, hasProductPhase]);

  const loadRun = useCallback(async () => {
    if (!runId) return;
    const { run, summary } = await api.getRun(runId);
    setRun(run);
    setSummary(summary);
  }, [runId]);

  const loadRunBatches = useCallback(async () => {
    if (!runId) return;
    setRunBatches(await api.listRunBatches(runId));
  }, [runId]);

  useEffect(() => {
    loadRunBatches();
  }, [loadRunBatches]);

  useEffect(() => {
    api.listVendorSummaries().then(setVendors);
  }, []);

  const loadRows = useCallback(async () => {
    if (!runId) return;
    const params: Record<string, string> = {};
    if (reviewClassFilter.length) params.reviewClass = reviewClassFilter.join(",");
    if (decisionFilter.length) {
      // The "Approved" filter checkbox represents both underlying decision
      // statuses (APPROVED and APPROVED_WARNING_ACK) -- the distinction
      // still lives in the Decision column/tooltip per row, it's just not
      // its own top-level filter.
      const expanded = decisionFilter.flatMap((d) => (d === "APPROVED" ? ["APPROVED", "APPROVED_WARNING_ACK"] : [d]));
      params.decisionStatus = expanded.join(",");
    }
    if (matchOutcomeFilter.length) params.matchOutcome = matchOutcomeFilter.join(",");
    if (search) params.search = search;
    if (showAllBrand) params.includeAllBrand = "true";
    const data = await api.getRunRows(runId, params);
    setRows(data);
  }, [runId, reviewClassFilter, decisionFilter, matchOutcomeFilter, search, showAllBrand]);

  /**
   * A real toggle, not just an additive checkbox: turning it on checks
   * every Review class box and scopes the outcome to exactly the three
   * Miva-anchored ones; turning it back off restores both to their normal
   * defaults, rather than leaving whatever state they were forced into.
   *
   * Review class isn't a meaningful filter for "show me this brand's whole
   * Miva catalog" -- a real missing-from-vendor product is BLOCKED unless
   * it's already marked discontinued, a synthesized "not tracked" row is
   * always UNCHANGED, and a genuine match could be CLEAN/WARNING/UNCHANGED
   * -- leaving any class unchecked silently drops part of the brand's real
   * population. And without the outcome restriction, every vendor-file-only
   * row (wrong brand, bad identifier, etc. -- never anchored to a Miva
   * product at all) floods back in too, since those also span every review
   * class.
   */
  function toggleShowAllBrand() {
    setShowAllBrand((prev) => {
      const next = !prev;
      if (next) {
        setReviewClassFilter(REVIEW_CLASS_FILTERS);
        setMatchOutcomeFilter(MIVA_ANCHORED_OUTCOMES);
      } else {
        setReviewClassFilter(DEFAULT_REVIEW_CLASS_FILTER);
        setMatchOutcomeFilter([]);
      }
      return next;
    });
  }

  useEffect(() => {
    loadRun();
  }, [loadRun]);

  useEffect(() => {
    loadRows();
  }, [loadRows]);

  function toggleFilter(list: string[], setList: (v: string[]) => void, value: string) {
    setList(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  }

  function vendorLabelForRuleId(ruleId: string): string {
    const vendorKey = vendorKeyFromRuleId(ruleId);
    return vendors.find((v) => v.vendorKey === vendorKey)?.vendorLabel ?? vendorKey;
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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

  const hasColumnFilters = Object.keys(columnFilterValues).length > 0;

  function clearColumnFiltersAndSort() {
    setColumnFilterValues({});
    setSortKey(null);
    setSortDir("asc");
  }

  function displayValue(raw: string): string {
    return raw === "" ? "(Blank)" : raw;
  }

  // Distinct values available per column, computed from the server-filtered
  // row set (not from other columns' active filters) -- like Excel's
  // AutoFilter dropdown listing every value that occurs in the column.
  const distinctValuesByColumn = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const col of columns) {
      const set = new Set<string>();
      for (const r of rows) set.add(displayValue(col.get(r)));
      map[col.key] = Array.from(set).sort((a, b) => a.localeCompare(b));
    }
    return map;
  }, [rows, columns]);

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

  useEffect(() => {
    if (!openFilterColumn) return;
    function handleClick(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (!target.closest(".col-filter-wrap")) setOpenFilterColumn(null);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [openFilterColumn]);

  useEffect(() => {
    if (!vendorReportMenuOpen) return;
    function handleClick(e: MouseEvent) {
      const target = e.target as HTMLElement;
      if (!target.closest(".vendor-report-menu-wrap")) setVendorReportMenuOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [vendorReportMenuOpen]);

  const autoApprovedCount = useMemo(() => rows.filter((r) => !!r.decision.standingApprovalId).length, [rows]);

  const displayedRows = useMemo(() => {
    let result = showAutoApproved ? rows : rows.filter((r) => !r.decision.standingApprovalId);
    for (const col of columns) {
      const allowed = columnFilterValues[col.key];
      if (allowed) result = result.filter((v) => allowed.has(displayValue(col.get(v))));
    }
    if (sortKey) {
      const col = columns.find((c) => c.key === sortKey);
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
  }, [rows, columnFilterValues, sortKey, sortDir, columns, showAutoApproved]);

  const selectableRowIds = useMemo(
    () => displayedRows.filter(({ row, decision }) => row.reviewClass === "CLEAN" && !decision.locked).map(({ row }) => row.id),
    [displayedRows],
  );
  const allSelectableSelected = selectableRowIds.length > 0 && selectableRowIds.every((id) => selected.has(id));

  function toggleSelectAllRows() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelectableSelected) {
        selectableRowIds.forEach((id) => next.delete(id));
      } else {
        selectableRowIds.forEach((id) => next.add(id));
      }
      return next;
    });
  }

  async function withBusy(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await fn();
    } catch (err) {
      console.error(err);
      setError(friendlyError(err, "Action failed."));
    } finally {
      setBusy(false);
    }
  }

  async function approveAllClean() {
    if (!window.confirm("Approve every clean, changed row in this run? This can be undone per-row until you generate a batch.")) return;
    await withBusy(async () => {
      const { approved } = await api.approveAllClean(runId!);
      if (approved === 0) setInfo("No eligible clean rows to approve -- everything clean was already decided or locked.");
      await Promise.all([loadRun(), loadRows()]);
    });
  }

  async function bulkAction(decision: "APPROVED") {
    if (!window.confirm(`Approve the ${selected.size} selected row${selected.size === 1 ? "" : "s"}? This can be undone per-row until you generate a batch.`)) return;
    await withBusy(async () => {
      const { applied, skipped } = await api.bulkDecision(runId!, [...selected], decision);
      if (skipped.length > 0) {
        setInfo(
          `Approved ${applied} of ${applied + skipped.length} selected row${applied + skipped.length === 1 ? "" : "s"} (${skipped.length} ${skipped.length === 1 ? "was" : "were"} ineligible -- not clean, locked, or already decided).`,
        );
      }
      setSelected(new Set());
      await Promise.all([loadRun(), loadRows()]);
    });
  }

  const loadStandingApprovals = useCallback(async () => {
    const list = await api.listStandingApprovals();
    setStandingApprovals(new Map(list.map((a) => [a.id, a])));
  }, []);

  useEffect(() => {
    loadStandingApprovals().catch(() => undefined);
  }, [loadStandingApprovals]);

  async function singleDecision(rowId: string, decision: string, remember = false) {
    await withBusy(async () => {
      await api.setDecision(runId!, rowId, decision, remember);
      if (remember) {
        setRememberIds((prev) => {
          const next = new Set(prev);
          next.delete(rowId);
          return next;
        });
        await loadStandingApprovals();
      }
      await Promise.all([loadRun(), loadRows()]);
    });
  }

  async function generateBatch() {
    if (
      !window.confirm(
        "Generate a batch from all currently-approved rows? Once generated, those rows' decisions can't be changed. Rows still pending won't be included.",
      )
    )
      return;
    await withBusy(async () => {
      const batch = await api.generateBatch(runId!);
      window.location.href = `/batches/${batch.id}`;
    });
  }

  function toggleVendorReportCategory(key: string) {
    setVendorReportCategories((prev) => (prev.includes(key) ? prev.filter((v) => v !== key) : [...prev, key]));
  }

  async function exportVendorExceptionReport() {
    setVendorReportMenuOpen(false);
    await withBusy(async () => {
      const file = await api.generateVendorExceptionReport(runId!, vendorReportCategories, vendorReportFormat, vendorReportAll);
      window.location.href = api.downloadFileUrl(file.id);
    });
  }

  if (!run) return <div>Loading...</div>;

  return (
    <div>
      {/* One compact header row (run id, instructions, run details, batches, links) so the rows table gets the vertical space. */}
      <div className="page-header">
        <h2>Run {run.id.slice(0, 8)}</h2>
        <InstructionsCard
        pageKey="run-review"
        description="Review this run's reconciliation results row by row."
        steps={[
          "Filter and search the rows below to focus on what needs attention.",
          "Approve or reject each row, or approve all clean rows at once.",
          "Generate a batch once you're done reviewing.",
          "Rows approved automatically by a standing approval are hidden by default; tick 'Show auto-approved' to see them.",
        ]}
      />
        <div className="run-meta">
          <span title={RUN_STATUS_TOOLTIPS[run.status]}>
            <span className={`pill ${runStatusPillClass(run.status)}`}>{run.status}</span>
          </span>
          <span>
            <strong>{vendorLabelForRuleId(run.ruleId)}</strong>
          </span>
          <span>{run.runDate}</span>
          {run.createdByLabel && <span title="Who started this run: Autopilot (automatic) or a person">Started by {run.createdByLabel}</span>}
          <span title="Which version of the vendor's file parser read this run's file. v1 for vendors with a single parser and for files uploaded before versions were recorded.">
            Parser {run.parserVersion ?? "v1"}
          </span>
          <span title={`A fingerprint of this vendor's settings (thresholds, matching strategy, brands) when the run was made. It changes whenever those settings change, so two runs with the same value used the same settings. Only relevant for debugging. Full value: ${run.ruleConfigHash}`}>
            Settings {run.ruleConfigHash.slice(0, 10)}
          </span>
          <a
            href={api.downloadFileUrl(run.vendorFileId)}
            title="Download the vendor's file this run used, exactly as it was uploaded, emailed or downloaded."
            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
          >
            <Download size={14} /> Download vendor file
          </a>
          {runBatches.length > 0 && (
            <span>
              Batch{runBatches.length === 1 ? "" : "es"}:{" "}
              {runBatches.map((b, i) => (
                <span key={b.id} title={`Created ${formatEastern(b.createdAt)}${b.rolledBackAt ? `, rolled back ${formatEastern(b.rolledBackAt)}` : ""}`}>
                  {i > 0 && ", "}
                  <Link to={`/batches/${b.id}`}>{b.id.slice(0, 8)}</Link>{" "}
                  <span className={`pill ${importStatusPillClass(b.importStatus)}`} title={IMPORT_STATUS_TOOLTIPS[b.importStatus]}>
                    {b.importStatus}
                  </span>
                  {b.rolledBackAt && (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, marginLeft: 4, color: "var(--muted)" }}>
                      <Undo2 size={12} /> rolled back
                    </span>
                  )}
                </span>
              ))}
            </span>
          )}
        </div>
        <div className="page-header-link">
          <Link to="/runs">← Back to run history</Link>
          {" · "}
          <Link
            to={`/audits?runId=${run.id}`}
            title="Read-only sanity check comparing this run's results against the previous manual process. Doesn't change any data."
          >
            Legacy comparison
          </Link>
        </div>
      </div>
      {run.status === "failed" && <ErrorBanner message={`Run failed: ${run.failureReason}`} />}

      {error && <ErrorBanner message={error} />}
      {info && <InfoBanner message={info} />}

      {summary && !summaryExpanded && (
        <div className="card run-summary-compact">
          <button type="button" className="intro-toggle" onClick={toggleSummary} title="Show the full summary tiles">
            <ChevronRight size={14} /> Summary
          </button>
          {[
            [summary.mivaBrandTotal ?? "—", "Miva catalog"],
            [summary.total, "rows"],
            [summary.byMatchOutcome?.MATCHED ?? 0, "matched"],
            [summary.byMatchOutcome?.["MISSING - REVIEW REQUIRED"] ?? 0, "Miva only"],
            [summary.changed, "changed"],
            [summary.byReviewClass?.CLEAN ?? 0, "clean"],
            [summary.byReviewClass?.WARNING ?? 0, "warning"],
            [summary.byReviewClass?.BLOCKED ?? 0, "blocked"],
            [summary.byReviewClass?.UNCHANGED ?? 0, "unchanged"],
            [summary.byDecisionStatus?.APPROVED ?? 0, "approved"],
            [summary.byDecisionStatus?.APPROVED_WARNING_ACK ?? 0, "approved (ack)"],
          ].map(([value, label]) => (
            <span key={String(label)}>
              <strong>{value}</strong> {label}
            </span>
          ))}
        </div>
      )}

      {summary && summaryExpanded && (
        <div className="card">
          <button type="button" className="intro-toggle" onClick={toggleSummary} style={{ marginBottom: 10 }}>
            <ChevronUp size={14} /> Hide summary
          </button>
          <div className="grid cols-11">
            <div
              className="stat"
              title="Every Miva catalog row under this vendor's brand(s), regardless of tracked flag or active status -- independent of what this run actually matched or missed. Blank when the Miva snapshot file is no longer available (predates a server restart)."
            >
              <div className="value">{summary.mivaBrandTotal ?? "—"}</div>
              <div className="label">Miva catalog (this brand)</div>
            </div>
            <div className="stat">
              <div className="value">{summary.total}</div>
              <div className="label">Total rows</div>
            </div>
            <div className="stat" title="Vendor rows whose UPC/SKU resolved to exactly one Miva product (matchOutcome MATCHED) -- present in both the vendor file and Miva.">
              <div className="value">{summary.byMatchOutcome?.MATCHED ?? 0}</div>
              <div className="label">Matched</div>
            </div>
            <div
              className="stat"
              title="Miva products not referenced by any vendor file row this run (matchOutcome MISSING - REVIEW REQUIRED) -- not in the vendor file at all, so possibly discontinued."
            >
              <div className="value">{summary.byMatchOutcome?.["MISSING - REVIEW REQUIRED"] ?? 0}</div>
              <div className="label">Miva only</div>
            </div>
            <div className="stat">
              <div className="value">{summary.changed}</div>
              <div className="label">Changed</div>
            </div>
            <div className="stat">
              <div className="value">{summary.byReviewClass?.CLEAN ?? 0}</div>
              <div className="label">Clean</div>
            </div>
            <div className="stat">
              <div className="value">{summary.byReviewClass?.WARNING ?? 0}</div>
              <div className="label">Warning</div>
            </div>
            <div className="stat">
              <div className="value">{summary.byReviewClass?.BLOCKED ?? 0}</div>
              <div className="label">Blocked</div>
            </div>
            <div className="stat">
              <div className="value">{summary.byReviewClass?.UNCHANGED ?? 0}</div>
              <div className="label">Unchanged</div>
            </div>
            <div className="stat">
              <div className="value">{summary.byDecisionStatus?.APPROVED ?? 0}</div>
              <div className="label">Approved</div>
            </div>
            <div className="stat">
              <div className="value">{summary.byDecisionStatus?.APPROVED_WARNING_ACK ?? 0}</div>
              <div className="label">Approved (ack)</div>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="toolbar">
          <button className="primary" onClick={approveAllClean} disabled={busy}>
            <CheckCheck size={16} /> Approve all clean
          </button>
          {selected.size > 0 && (
            <button className="success" onClick={() => bulkAction("APPROVED")} disabled={busy}>
              <Check size={16} /> Approve selected clean rows
            </button>
          )}
          <button className="charcoal" onClick={generateBatch} disabled={busy}>
            <FileOutput size={16} /> Generate batch
          </button>
          <button
            onClick={() => {
              window.location.href = api.mivaMpnUpdatesUrl(runId!);
            }}
            disabled={busy}
            title="Excel list of every product whose vendor file shows its UPC under more than one SKU, with Miva's current MPN and each SKU's quantity, so Miva MPNs can be checked and fixed in one pass. Empty when this run has none."
          >
            <Download size={16} /> Export Miva MPN updates
          </button>
          <div className="vendor-report-menu-wrap" style={{ position: "relative" }}>
            <button
              onClick={() => setVendorReportMenuOpen((v) => !v)}
              disabled={busy}
              title="Generates a file listing problems found in the vendor's file (duplicates, missing data, etc.) that you can send back to the vendor so they can fix it."
            >
              <Download size={16} /> Export vendor exception report
            </button>
            {vendorReportMenuOpen && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  left: 0,
                  background: "white",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
                  padding: 10,
                  width: 300,
                  zIndex: 20,
                }}
              >
                <p style={{ fontSize: 12, color: "var(--muted)", margin: "0 0 8px" }}>
                  {vendorReportAll
                    ? "Every row from the vendor file and every Miva product for this brand will be exported, whatever its match status or warnings. All categories are included."
                    : "A report for the vendor, listing problems in their file so they can fix it for next time. Choose which categories to include -- unmatched-in-Miva is huge and usually not a vendor error, so it's off by default."}
                </p>
                <label
                  style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, padding: "3px 0 8px", fontWeight: 700 }}
                  title="Ignores the categories below and exports every row from the vendor file plus every Miva product for this brand, with the Miva Active flag, whatever its match status or review class."
                >
                  <input type="checkbox" checked={vendorReportAll} onChange={(e) => setVendorReportAll(e.target.checked)} />
                  Export all records (everything in the file and in Miva)
                </label>
                {Object.entries(VENDOR_EXCEPTION_CATEGORY_LABELS).map(([key, label]) => (
                  <label key={key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, padding: "3px 0", opacity: vendorReportAll ? 0.45 : 1 }}>
                    <input
                      type="checkbox"
                      disabled={vendorReportAll}
                      checked={vendorReportAll || vendorReportCategories.includes(key)}
                      onChange={() => toggleVendorReportCategory(key)}
                    />
                    {label}
                  </label>
                ))}
                <div style={{ display: "flex", gap: 12, marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                    <input
                      type="radio"
                      name="vendorReportFormat"
                      checked={vendorReportFormat === "xlsx"}
                      onChange={() => setVendorReportFormat("xlsx")}
                    />
                    Excel (.xlsx)
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                    <input
                      type="radio"
                      name="vendorReportFormat"
                      checked={vendorReportFormat === "csv"}
                      onChange={() => setVendorReportFormat("csv")}
                    />
                    CSV
                  </label>
                </div>
                <button
                  className="primary"
                  style={{ marginTop: 8, width: "100%" }}
                  onClick={exportVendorExceptionReport}
                  disabled={busy || (!vendorReportAll && vendorReportCategories.length === 0)}
                >
                  Export {vendorReportFormat === "xlsx" ? "Excel" : "CSV"}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="filters">
          <span style={{ fontWeight: 700 }}>Review class:</span>
          {REVIEW_CLASS_FILTERS.map((c) => (
            <label key={c} title={REVIEW_CLASS_TOOLTIPS[c]}>
              <input
                type="checkbox"
                checked={reviewClassFilter.includes(c)}
                onChange={() => toggleFilter(reviewClassFilter, setReviewClassFilter, c)}
              />{" "}
              {c}
            </label>
          ))}
          <span style={{ marginLeft: 16, fontWeight: 700 }}>Decision:</span>
          {DECISION_FILTERS.map((c) => (
            <label key={c} title={DECISION_TOOLTIPS[c]}>
              <input
                type="checkbox"
                checked={decisionFilter.includes(c)}
                onChange={() => toggleFilter(decisionFilter, setDecisionFilter, c)}
              />{" "}
              {c}
            </label>
          ))}
          <label title="Adds a 'Changed fields' column listing which of the six managed fields actually differ -- Current/Proposed status only shows one of them.">
            <input type="checkbox" checked={highlightDiff} onChange={(e) => setHighlightDiff(e.target.checked)} /> Highlight differences
          </label>
          <label title="Rows a standing approval ('Remember for future runs') already approved this run. They're hidden by default because they need no action; they still go into the next batch.">
            <input type="checkbox" checked={showAutoApproved} onChange={(e) => setShowAutoApproved(e.target.checked)} /> Show auto-approved ({autoApprovedCount})
          </label>
          <label
            style={{ marginLeft: 16 }}
            title="Shows this vendor's entire Miva brand catalog, and only that -- every Matched and Missing product regardless of review class, plus products this run has nothing to say about at all (almost always a blank tracked flag; purely informational, can never be approved). Also checks every Review class box and restricts the list to just these, so vendor-file-only rows (wrong brand, bad identifier, etc.) don't flood back in. Unchecking restores the default Review class view."
          >
            <input type="checkbox" checked={showAllBrand} onChange={toggleShowAllBrand} /> Show all Miva products
          </label>
          <div className="search-input" style={{ marginLeft: 16 }}>
            <Search size={14} />
            <input
              type="text"
              placeholder="Search item / UPC / product code"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <span style={{ marginLeft: "auto", color: "var(--muted)", whiteSpace: "nowrap" }}>
            Showing {displayedRows.length} of {rows.length} row{rows.length === 1 ? "" : "s"}
            {selected.size > 0 && ` · ${selected.size} selected`}
            {(hasColumnFilters || sortKey) && (
              <>
                {" "}
                ·{" "}
                <button style={{ padding: "2px 8px" }} onClick={clearColumnFiltersAndSort}>
                  Clear column filters/sort
                </button>
              </>
            )}
          </span>
        </div>

        <div className="table-scroll" ref={scrollRef} style={{ height: tableHeight, maxHeight: tableHeight }}>
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={allSelectableSelected}
                    onChange={toggleSelectAllRows}
                    disabled={selectableRowIds.length === 0}
                    title="Select all clean, unlocked rows currently shown"
                  />
                </th>
                {columns.map((col) => {
                  const active = Boolean(columnFilterValues[col.key]);
                  const allValues = distinctValuesByColumn[col.key] ?? [];
                  const selectedSet = effectiveSelectedFor(col.key);
                  const visibleValues = popoverSearch
                    ? allValues.filter((v) => v.toLowerCase().includes(popoverSearch.toLowerCase()))
                    : allValues;
                  return (
                    <th key={col.key} style={{ zIndex: 2 }}>
                      <div className="col-filter-wrap" style={{ position: "relative", display: "flex", alignItems: "center", gap: 4 }}>
                        <span
                          onClick={() => toggleSort(col.key)}
                          title={col.title}
                          style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer", userSelect: "none" }}
                        >
                          {col.label}
                          {sortKey === col.key && (sortDir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                        </span>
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
                              {visibleValues.map((val) => (
                                <label key={val} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, padding: "2px 0" }}>
                                  <input
                                    type="checkbox"
                                    checked={selectedSet.has(val)}
                                    onChange={() => toggleValue(col.key, val)}
                                  />
                                  {val}
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </th>
                  );
                })}
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {displayedRows.map(({ row, decision }) => {
                const changedFieldsForRow = highlightDiff ? diffFields(row.current, row.proposed) : [];
                const highlightStyle = { background: "var(--amber-soft)" };
                return (
                <tr key={row.id}>
                  <td>
                    {row.reviewClass === "CLEAN" && !decision.locked && (
                      <input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleSelect(row.id)} />
                    )}
                  </td>
                  <td>{row.productCode ?? "-"}</td>
                  <td title={ITEM_NO_TOOLTIP}>{row.itemNo ?? "-"}</td>
                  <td title={UPC_SKU_TOOLTIP}>{row.rawUpc ?? "-"}</td>
                  <td title="Matched: present in both the vendor file and Miva. Miva only: a Miva product not referenced by any vendor file row this run.">
                    {MATCH_OUTCOME_LABELS[row.matchOutcome] ?? row.matchOutcome}
                  </td>
                  <td>
                    <span className={`pill ${pillClass(row.reviewClass)}`} title={CLASS_TOOLTIP}>
                      {row.reviewClass}
                    </span>
                  </td>
                  <td>
                    {row.warningCodes.length === 0 && row.blockerCodes.length === 0 ? (
                      "-"
                    ) : (
                      <div className="warning-pills">
                        {row.warningCodes.map((code) => (
                          <span key={code} className="pill warning">
                            {code}
                          </span>
                        ))}
                        {row.blockerCodes.map((code) => (
                          <span key={code} className="pill blocked">
                            {code}
                          </span>
                        ))}
                      </div>
                    )}
                    {row.warningCodes.includes("SHARED_MIVA_KEY") && (
                      <div title={SHARED_KEY_TOOLTIP} style={{ color: "var(--muted)", fontSize: 12, marginTop: 4 }}>
                        {row.reviewClass === "UNCHANGED"
                          ? "Shares its SKU/UPC with other products. This one already matches, so there is nothing to approve."
                          : "Shares its SKU/UPC with other products. Each is reviewed on its own; approving this one updates only this product."}
                      </div>
                    )}
                    {row.skuSiblings && (
                      <div title={SKU_SIBLINGS_TOOLTIP} style={{ color: "var(--muted)", fontSize: 12, marginTop: 4 }}>
                        {skuSiblingsText(row.skuSiblings)}
                      </div>
                    )}
                  </td>
                  <td>{row.totalQtyRaw ?? "-"}</td>
                  <td>{row.current.simpleInventory ?? "-"}</td>
                  <td style={changedFieldsForRow.includes("simpleInventory") ? highlightStyle : undefined}>
                    {row.proposed.simpleInventory ?? "-"}
                  </td>
                  <td style={changedFieldsForRow.includes("restockMessage") ? highlightStyle : undefined}>
                    {row.proposed.restockMessage ?? "-"}
                  </td>
                  {hasProductPhase && <td>{row.productPhase ?? "-"}</td>}
                  {highlightDiff && (
                    <td title={CHANGED_FIELDS_TOOLTIP} style={changedFieldsForRow.length > 0 ? highlightStyle : undefined}>
                      {changedFieldsForRow.map((f) => MANAGED_FIELD_LABELS[f]).join(", ") || "-"}
                      {changedFieldsForRow.length > 0 && !changedFieldsForRow.includes("simpleInventory") && !changedFieldsForRow.includes("restockMessage") && (
                        <div style={{ color: "var(--muted)", fontSize: 12 }}>Status and restock unchanged</div>
                      )}
                    </td>
                  )}
                  <td>
                    <span className={`pill ${pillClass(decision.status)}`}>{decision.status}</span>
                    {decision.locked && (
                      <span title="Locked because this row is already part of a generated batch and can no longer be changed."> (frozen)</span>
                    )}
                    {decision.standingApprovalId && (
                      <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 4 }} title={STANDING_APPROVAL_TOOLTIP}>
                        {standingApprovalLabel(standingApprovals.get(decision.standingApprovalId))}
                      </div>
                    )}
                  </td>
                  <td>
                    {!decision.locked && row.reviewClass === "CLEAN" && (
                      <button className="success-soft" onClick={() => singleDecision(row.id, "APPROVED")} disabled={busy}>
                        Approve
                      </button>
                    )}
                    {!decision.locked && row.reviewClass === "WARNING" && !decision.standingApprovalId && (
                      <button
                        className="success-soft"
                        onClick={() => singleDecision(row.id, "APPROVED_WARNING_ACK", rememberIds.has(row.id))}
                        disabled={busy}
                      >
                        Acknowledge &amp; approve
                      </button>
                    )}
                    {!decision.locked && row.reviewClass === "WARNING" && !decision.standingApprovalId && row.isEligibleForApproval && row.standingApproval && currentUser?.isFinalApprover && (
                      <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, marginTop: 4 }} title={REMEMBER_TOOLTIP}>
                        <input
                          type="checkbox"
                          checked={rememberIds.has(row.id)}
                          disabled={busy}
                          onChange={(e) =>
                            setRememberIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(row.id);
                              else next.delete(row.id);
                              return next;
                            })
                          }
                        />
                        Remember for future runs
                      </label>
                    )}
                    {!decision.locked && decision.status !== "PENDING" && (
                      <>
                        {" "}
                        <button onClick={() => singleDecision(row.id, "PENDING")} disabled={busy}>
                          Reset to pending
                        </button>
                      </>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
