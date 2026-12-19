import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type ReleaseNoteEntry } from "../api";
import { InstructionsCard } from "../components/InstructionsCard";
import { useAuth } from "../AuthContext";
import { Users, Truck, Trash2, Settings, Plug, Activity, Mail, Timer, ToggleRight, Inbox, PackageX, Star, ChevronRight, ChevronUp } from "lucide-react";

/** "2026-10-07" -> "2026.10.07", matching the app's date-based version-number format. */
function formatVersion(isoDate: string): string {
  return isoDate.replace(/-/g, ".");
}

/** Collapsed by default -- only expanded if the viewer has explicitly expanded it before. Keyed per user, like InstructionsCard. */
function loadChangelogCollapsed(userId: string | undefined): boolean {
  try {
    const stored = localStorage.getItem(`cw-changelog-collapsed-${userId ?? "anon"}`);
    return stored === null ? true : stored === "1";
  } catch {
    return true;
  }
}

function saveChangelogCollapsed(userId: string | undefined, collapsed: boolean) {
  try {
    localStorage.setItem(`cw-changelog-collapsed-${userId ?? "anon"}`, collapsed ? "1" : "0");
  } catch {
    // per-viewer convenience only -- fine to silently skip if storage is unavailable
  }
}

export default function SettingsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [commitSha, setCommitSha] = useState<string | null>(null);
  const [releaseNotes, setReleaseNotes] = useState<ReleaseNoteEntry[]>([]);
  const [changelogCollapsed, setChangelogCollapsed] = useState(() => loadChangelogCollapsed(user?.id));

  function toggleChangelog() {
    setChangelogCollapsed((prev) => {
      const next = !prev;
      saveChangelogCollapsed(user?.id, next);
      return next;
    });
  }

  useEffect(() => {
    api
      .getHealth()
      .then((h) => setCommitSha(h.commitSha))
      .catch(() => setCommitSha(null));
    api.getReleaseNotes().then(setReleaseNotes).catch(() => setReleaseNotes([]));
  }, []);

  return (
    <div>
      <div className="page-header">
        <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Settings size={24} strokeWidth={2.25} /> Settings
        </h2>
        <InstructionsCard pageKey="settings" description="Admin-only tools for managing users, vendors, and stored data." />
      </div>
      <div className="grid cols-3">
        <Link to="/settings/users" className="card settings-tile">
          <div className="settings-tile-icon">
            <Users size={24} />
          </div>
          <h3>Manage Users</h3>
          <p>Add operators and admins, change roles, deactivate accounts.</p>
        </Link>
        <Link to="/settings/vendors" className="card settings-tile">
          <div className="settings-tile-icon">
            <Truck size={24} />
          </div>
          <h3>Manage Vendors</h3>
          <p>Configure vendor file shapes, column mappings, and matching rules.</p>
        </Link>
        <Link to="/settings/discontinued-list" className="card settings-tile">
          <div className="settings-tile-icon">
            <PackageX size={24} />
          </div>
          <h3>Discontinued List</h3>
          <p>See every product a vendor has discontinued (Olliix, Gobi and any vendor with a status column), and bring back any that return.</p>
        </Link>
        <Link to="/settings/clear-data" className="card settings-tile">
          <div className="settings-tile-icon">
            <Trash2 size={24} />
          </div>
          <h3>Clear Data</h3>
          <p>
            <strong>Permanently</strong> delete old runs, batches, and their files to free up space, or reset for a
            fresh install.
          </p>
        </Link>
        <Link to="/settings/miva-connection" className="card settings-tile">
          <div className="settings-tile-icon">
            <Plug size={24} />
          </div>
          <h3>Miva Connection</h3>
          <p>Switch between the Development and Live Miva sites, and reset the dev store's products to a baseline.</p>
        </Link>
        <Link to="/settings/email-reports" className="card settings-tile">
          <div className="settings-tile-icon">
            <Mail size={24} />
          </div>
          <h3>Email Reports</h3>
          <p>Choose who receives the summary email sent whenever a batch is pushed or rolled back on the live site.</p>
        </Link>
        <Link to="/settings/session-timeout" className="card settings-tile">
          <div className="settings-tile-icon">
            <Timer size={24} />
          </div>
          <h3>Session Timeout</h3>
          <p>Set how long a user can stay idle before they're automatically signed out.</p>
        </Link>
        {isAdmin && (
          <Link to="/settings/shopper-approved" className="card settings-tile">
            <div className="settings-tile-icon">
              <Star size={24} />
            </div>
            <h3>Shopper Approved Feed</h3>
            <p>A private link that keeps Shopper Approved's product list in step with the live Miva catalog.</p>
          </Link>
        )}
        {isAdmin && (
          <Link to="/settings/features" className="card settings-tile">
            <div className="settings-tile-icon">
              <ToggleRight size={24} />
            </div>
            <h3>Features</h3>
            <p>Turn optional features, like saved Catalog views, on or off for everyone.</p>
          </Link>
        )}
        {isAdmin && (
          <Link to="/settings/autopilot" className="card settings-tile">
            <div className="settings-tile-icon">
              <Inbox size={24} />
            </div>
            <h3>Autopilot</h3>
            <p>Handle vendor files emailed to the inventory mailbox: who may send, which vendors, and what happened.</p>
          </Link>
        )}
        {isAdmin && (
          <Link to="/settings/activity-log" className="card settings-tile">
            <div className="settings-tile-icon">
              <Activity size={24} />
            </div>
            <h3>Activity Log</h3>
            <p>Browse every significant action recorded across the app (runs, batches, vendor/user changes, etc.).</p>
          </Link>
        )}
      </div>
      {(commitSha || releaseNotes.length > 0) && (
        <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 24 }}>
          {releaseNotes.length > 0 && <>Version: {formatVersion(releaseNotes[0]!.date)} · </>}
          {commitSha && <>Build: {commitSha.slice(0, 7)}</>}
        </p>
      )}
      {releaseNotes.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <button
            type="button"
            onClick={toggleChangelog}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              width: "100%",
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <h3 style={{ margin: 0 }}>Changelog</h3>
            {changelogCollapsed ? <ChevronRight size={14} /> : <ChevronUp size={14} />}
          </button>
          {!changelogCollapsed &&
            releaseNotes.map((entry) => (
              <div key={entry.date} style={{ marginTop: 12 }}>
                <p style={{ fontWeight: 700, fontSize: 13, marginBottom: 4 }}>{formatVersion(entry.date)}</p>
                <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                  {entry.items.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
