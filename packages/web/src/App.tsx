import { useEffect, useState } from "react";
import { Routes, Route, Navigate, NavLink, useLocation } from "react-router-dom";
import { api } from "./api";
import { AuthProvider, useAuth } from "./AuthContext";
import { ThemeProvider, useTheme } from "./ThemeContext";
import { Glossary } from "./components/Glossary";
import LoginPage from "./pages/LoginPage";
import HomePage from "./pages/HomePage";
import RunReviewPage from "./pages/RunReviewPage";
import RunHistoryPage from "./pages/RunHistoryPage";
import BatchDetailPage from "./pages/BatchDetailPage";
import CatalogPage from "./pages/CatalogPage";
import AuditsReviewsPage from "./pages/AuditsReviewsPage";
import ManageUsersPage from "./pages/ManageUsersPage";
import ManageVendorsPage from "./pages/ManageVendorsPage";
import SettingsPage from "./pages/SettingsPage";
import ClearDataPage from "./pages/ClearDataPage";
import MivaConnectionPage from "./pages/MivaConnectionPage";
import EmailReportsPage from "./pages/EmailReportsPage";
import SessionTimeoutPage from "./pages/SessionTimeoutPage";
import FeaturesPage from "./pages/FeaturesPage";
import AutopilotPage from "./pages/AutopilotPage";
import ActivityLogPage from "./pages/ActivityLogPage";
import DiscontinuedListPage from "./pages/DiscontinuedListPage";
import ShopperApprovedFeedPage from "./pages/ShopperApprovedFeedPage";
import { DataSizeAlert } from "./components/DataSizeAlert";
import { ActiveSiteBanner } from "./components/ActiveSiteBanner";
import { IdleTimeoutGuard } from "./components/IdleTimeoutGuard";
import ChatbotLayout, { ChatbotHome, canUseChatbot } from "./chat/ChatbotLayout";
import ChatOverviewPage from "./chat/ChatOverviewPage";
import ChatTranscriptsPage from "./chat/ChatTranscriptsPage";
import ChatAnswersPage from "./chat/ChatAnswersPage";
import ChatStylePage from "./chat/ChatStylePage";
import ChatSettingsPage from "./chat/ChatSettingsPage";
import { Sun, Moon, RefreshCcw, History, Layers, ClipboardCheck, Settings, HelpCircle, Bot } from "lucide-react";

function Shell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [activeSite, setActiveSite] = useState<"development" | "live" | null>(null);

  // Refetched on every navigation (not just once on mount) so switching the
  // active site on the Miva Connection page is reflected here as soon as the
  // admin navigates away from it, without needing a full page reload.
  useEffect(() => {
    api
      .getMivaApiStatus()
      .then((s) => setActiveSite(s.activeSite))
      .catch(() => setActiveSite(null));
  }, [location.pathname]);
  // Also updates immediately on a same-page site switch (Miva Connection page), which doesn't
  // change location.pathname and so wouldn't otherwise be picked up by the effect above.
  useEffect(() => {
    function onSiteChanged(e: Event) {
      setActiveSite((e as CustomEvent<"development" | "live">).detail);
    }
    window.addEventListener("miva-active-site-changed", onSiteChanged);
    return () => window.removeEventListener("miva-active-site-changed", onSiteChanged);
  }, []);
  // A run's review page (/runs/:runId) and a batch's detail page
  // (/batches/:batchId) are both reached either from Home (start a new
  // reconciliation) or from Run History (open an existing row) -- but
  // either way they're drill-down views of a run or the batch it produced,
  // so "Run History" is the section that owns them regardless of which
  // page you clicked in from. NavLink's own prefix matching only covers
  // /runs/*, not /batches/*, hence the explicit check here.
  const runHistoryActive = location.pathname.startsWith("/runs") || location.pathname.startsWith("/batches");
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">
            <img
              src={theme === "dark" ? "/cozywinters-logo-dark.png" : "/cozywinters-logo-light.png"}
              alt="CozyWinters"
            />
          </div>
          <div className="brand-subtitle">Automated Inventory System</div>
        </div>
        <nav>
          <NavLink to="/" end>
            <RefreshCcw size={19} strokeWidth={2.5} /> Inventory Update
          </NavLink>
          <NavLink to="/runs" className={() => (runHistoryActive ? "active" : "")}>
            <History size={19} strokeWidth={2.5} /> Run History
          </NavLink>
          <NavLink to="/catalog">
            <Layers size={19} strokeWidth={2.5} /> Miva Catalog
          </NavLink>
          <NavLink to="/audits">
            <ClipboardCheck size={19} strokeWidth={2.5} /> Audits &amp; Reviews
          </NavLink>
          {canUseChatbot(user) && (
            <NavLink to="/chatbot">
              <Bot size={19} strokeWidth={2.5} /> Chatbot
            </NavLink>
          )}
          {user?.role === "admin" && (
            <NavLink to="/settings">
              <Settings size={19} strokeWidth={2.5} /> Settings
            </NavLink>
          )}
        </nav>
        <div style={{ marginTop: 32, fontSize: 12, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 8 }}>
          {/* This pill is about the inventory Miva connection only; the chatbot screens have their own band, so it is hidden there. */}
          {activeSite && !location.pathname.startsWith("/chatbot") && (
            <div
              className={`pill ${activeSite === "live" ? "clean" : "blocked"}`}
              style={{ alignSelf: "flex-start" }}
              title={
                activeSite === "live"
                  ? "Every Miva pull/push right now hits the real, live store."
                  : "Every Miva pull/push right now hits the Development store, not Live."
              }
            >
              {activeSite === "live" ? "LIVE Miva store" : "Dev Miva store"}
            </div>
          )}
          <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{user?.email}</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button style={{ flex: 1 }} onClick={() => logout()}>
              Sign out
            </button>
            <button onClick={() => setGlossaryOpen(true)} title="Glossary of terms used in this app">
              <HelpCircle size={16} />
            </button>
          </div>
        </div>
      </aside>
      {glossaryOpen && <Glossary onClose={() => setGlossaryOpen(false)} />}
      <IdleTimeoutGuard />
      <button
        className="theme-toggle-corner"
        onClick={toggleTheme}
        title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      >
        {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
      </button>
      <main className="main">
        {/* The chatbot screens have their own LIVE / TEST ONLY band; the Miva-site banner would only add a second, unrelated color. */}
        {!location.pathname.startsWith("/chatbot") && <ActiveSiteBanner activeSite={activeSite} isAdmin={user?.role === "admin"} />}
        <DataSizeAlert />
        {children}
      </main>
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactElement }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div style={{ padding: 40 }}>Loading...</div>;
  // Carries the originally-requested URL (e.g. a run/batch link from an
  // email, opened signed-out in a browser with no session) through to
  // LoginPage, so a successful sign-in lands back on it instead of always
  // bouncing to the home page.
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <Shell>{children}</Shell>;
}

export default function App() {
  return (
    <ThemeProvider>
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/"
          element={
            <RequireAuth>
              <HomePage />
            </RequireAuth>
          }
        />
        <Route
          path="/runs"
          element={
            <RequireAuth>
              <RunHistoryPage />
            </RequireAuth>
          }
        />
        <Route
          path="/runs/:runId"
          element={
            <RequireAuth>
              <RunReviewPage />
            </RequireAuth>
          }
        />
        <Route
          path="/catalog"
          element={
            <RequireAuth>
              <CatalogPage />
            </RequireAuth>
          }
        />
        <Route
          path="/audits"
          element={
            <RequireAuth>
              <AuditsReviewsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings"
          element={
            <RequireAuth>
              <SettingsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/users"
          element={
            <RequireAuth>
              <ManageUsersPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/vendors"
          element={
            <RequireAuth>
              <ManageVendorsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/shopper-approved"
          element={
            <RequireAuth>
              <ShopperApprovedFeedPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/clear-data"
          element={
            <RequireAuth>
              <ClearDataPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/miva-connection"
          element={
            <RequireAuth>
              <MivaConnectionPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/email-reports"
          element={
            <RequireAuth>
              <EmailReportsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/session-timeout"
          element={
            <RequireAuth>
              <SessionTimeoutPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/autopilot"
          element={
            <RequireAuth>
              <AutopilotPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/features"
          element={
            <RequireAuth>
              <FeaturesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/discontinued-list"
          element={
            <RequireAuth>
              <DiscontinuedListPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings/activity-log"
          element={
            <RequireAuth>
              <ActivityLogPage />
            </RequireAuth>
          }
        />
        <Route
          path="/chatbot"
          element={
            <RequireAuth>
              <ChatbotHome />
            </RequireAuth>
          }
        />
        <Route
          path="/chatbot/:target"
          element={
            <RequireAuth>
              <ChatbotLayout />
            </RequireAuth>
          }
        >
          <Route index element={<ChatOverviewPage />} />
          <Route path="transcripts" element={<ChatTranscriptsPage />} />
          <Route path="answers" element={<ChatAnswersPage />} />
          <Route path="look" element={<ChatStylePage />} />
          <Route path="settings" element={<ChatSettingsPage />} />
        </Route>
        <Route
          path="/batches/:batchId"
          element={
            <RequireAuth>
              <BatchDetailPage />
            </RequireAuth>
          }
        />
      </Routes>
    </AuthProvider>
    </ThemeProvider>
  );
}
