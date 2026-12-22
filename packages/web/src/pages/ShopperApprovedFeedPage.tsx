import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiRequestError, type ShopperApprovedFeedStatus } from "../api";
import { InstructionsCard } from "../components/InstructionsCard";
import { ErrorBanner } from "../components/ErrorBanner";
import { formatEastern } from "../lib/format";
import { useAuth } from "../AuthContext";

export default function ShopperApprovedFeedPage() {
  const { user } = useAuth();
  const [status, setStatus] = useState<ShopperApprovedFeedStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmingReplace, setConfirmingReplace] = useState(false);

  useEffect(() => {
    api
      .getShopperApprovedFeed()
      .then(setStatus)
      .catch((err) => setError(err instanceof ApiRequestError ? err.body.message : "Failed to load the feed status."));
  }, []);

  async function act(fn: () => Promise<ShopperApprovedFeedStatus>) {
    setBusy(true);
    setError(null);
    setConfirmingReplace(false);
    try {
      setStatus(await fn());
    } catch (err) {
      console.error(err);
      setError(err instanceof ApiRequestError ? err.body.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  if (user?.role !== "admin") {
    return (
      <div>
        <h2>Shopper Approved feed</h2>
        <p>Only admins can see this page.</p>
      </div>
    );
  }

  const url = status?.path ? `${window.location.origin}${status.path}` : null;
  const c = status?.counts;

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("The browser blocked copying. Select the link and copy it by hand.");
    }
  }

  return (
    <div>
      <div className="page-header">
        <h2>Shopper Approved feed</h2>
        <InstructionsCard
          pageKey="shopper-approved-feed"
          description="A product list Shopper Approved reads by itself once a week, so its product list stays in step with Miva."
          steps={[
            "Turn the feed on to get a private link. The link is the only thing protecting the feed, so treat it like a password.",
            "Download the preview to check what Shopper Approved would read.",
            "Paste the link into Shopper Approved under Setup > Product Integration > Enter your Product Feed URL, and Submit.",
          ]}
        />
      </div>
      <p>
        <Link to="/settings">Back to Settings</Link>
      </p>
      {error && <ErrorBanner message={error} />}
      <div className="card">
        <h3>Feed</h3>
        {!status ? (
          "Loading..."
        ) : !status.enabled ? (
          <>
            <p style={{ fontSize: 13, color: "var(--muted)" }}>
              The feed is off. Nothing is shared until you turn it on.
            </p>
            <button onClick={() => act(api.enableShopperApprovedFeed)} disabled={busy}>
              Turn on and create the link
            </button>
          </>
        ) : (
          <>
            <p style={{ fontSize: 13, color: "var(--muted)" }}>
              The feed is on. Give this link to Shopper Approved. It is rebuilt from the newest live Miva catalog pull every time
              they read it, and the hub pulls a fresh catalog around 4:30 AM Eastern if the last one is over 20 hours old.
            </p>
            <input readOnly value={url ?? ""} style={{ width: "100%" }} onFocus={(e) => e.target.select()} aria-label="Feed link" />
            <div className="toolbar" style={{ marginTop: 10, flexWrap: "wrap" }}>
              <button onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
              <button onClick={() => { window.location.href = "/api/admin/shopper-approved-feed/preview.csv"; }}>Download preview</button>
              {!confirmingReplace ? (
                <button className="ghost" onClick={() => setConfirmingReplace(true)} disabled={busy}>
                  Replace link...
                </button>
              ) : (
                <>
                  <span style={{ fontSize: 13 }}>The old link stops working at once. Shopper Approved will need the new one.</span>
                  <button onClick={() => act(api.regenerateShopperApprovedFeed)} disabled={busy}>
                    Yes, replace it
                  </button>
                  <button className="ghost" onClick={() => setConfirmingReplace(false)}>
                    Cancel
                  </button>
                </>
              )}
              <button className="ghost" onClick={() => act(api.disableShopperApprovedFeed)} disabled={busy}>
                Turn off
              </button>
            </div>
          </>
        )}
      </div>
      {status && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>What is in it</h3>
          {status.problem ? (
            <ErrorBanner message={status.problem} />
          ) : c ? (
            <>
              <p>
                <strong>{c.rows.toLocaleString()}</strong> active products: {c.normals.toLocaleString()} normal,{" "}
                {c.variants.toLocaleString()} variant (grouped under their parent) and {c.parents.toLocaleString()} parent with no available
                variants. Each row has the product code, name, description, brand, page link, image, MPN, group ID and GTIN. From the
                live Miva catalog pulled {status.snapshot ? formatEastern(status.snapshot.uploadedAt) : ""}.
              </p>
              <ul style={{ fontSize: 13, color: "var(--muted)" }}>
                <li>{c.missingImage.toLocaleString()} of them have no image in Miva.</li>
                <li>{c.missingUrl.toLocaleString()} have no product page link in Miva.</li>
                <li>{c.missingDescription.toLocaleString()} have no feed description (recommended, not required).</li>
                <li>{c.missingIdentifier.toLocaleString()} have neither a GTIN nor both a brand and an MPN (Shopper Approved needs one or the other).</li>
              </ul>
            </>
          ) : null}
          <p style={{ fontSize: 13, color: "var(--muted)" }}>
            {status.lastFetchedAt
              ? `Shopper Approved last read the link ${formatEastern(status.lastFetchedAt)}.`
              : "Shopper Approved has not read the link yet."}
            {status.lastRefresh &&
              ` Last nightly check ${formatEastern(status.lastRefresh.at)}: ${
                status.lastRefresh.error ? `problem, ${status.lastRefresh.error}` : status.lastRefresh.pulled ? "pulled a fresh catalog." : "catalog was recent enough."
              }`}
          </p>
        </div>
      )}
    </div>
  );
}
