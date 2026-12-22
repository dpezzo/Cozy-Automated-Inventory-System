import { useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { Bot } from "lucide-react";
import { useAuth } from "../AuthContext";
import { environmentOf, isChatTarget, storeOf, targetOf, type ChatEnvironment, type ChatStoreName, type ChatTarget } from "./chatApi";
import { TargetBand } from "./TargetBand";
import type { ChatOutletContext } from "./useChatTarget";

const TABS = [
  { path: "", label: "Overview" },
  { path: "transcripts", label: "Transcripts" },
  { path: "answers", label: "Answers" },
  { path: "look", label: "Look" },
  { path: "settings", label: "Settings" },
] as const;

/** /chatbot opens on Alpine live, read-only screens first; nothing changes until a person confirms. */
export function ChatbotHome() {
  return <Navigate to="/chatbot/alpine-live" replace />;
}

/** Whether this person may use the chatbot screens (the server enforces the same rule). */
export function canUseChatbot(user: { role: string; isFinalApprover?: boolean } | null): boolean {
  return !!user && (user.role === "admin" || !!user.isFinalApprover);
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: { value: T; text: string }[];
  onPick: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} style={{ display: "inline-flex", border: "1px solid var(--border-strong)", borderRadius: 8, overflow: "hidden" }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onPick(o.value)}
          style={{
            border: 0,
            borderRadius: 0,
            fontWeight: o.value === value ? 700 : 500,
            background: o.value === value ? "var(--charcoal)" : "var(--panel)",
            color: o.value === value ? "var(--panel)" : "var(--text)",
          }}
        >
          {o.text}
        </button>
      ))}
    </div>
  );
}

export default function ChatbotLayout() {
  const { user } = useAuth();
  const { target } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [dirty, setDirty] = useState(false);

  if (!canUseChatbot(user)) {
    return (
      <div className="card">
        <h3>Chatbot</h3>
        <p>Only Cale and Darren can use the chatbot screens.</p>
      </div>
    );
  }
  if (!isChatTarget(target)) return <Navigate to="/chatbot/alpine-live" replace />;

  const current: ChatTarget = target;
  const tab = location.pathname.split("/")[3] ?? "";

  function switchTo(next: ChatTarget) {
    if (next === current) return;
    if (dirty && !window.confirm("You have unsaved changes on this screen. Switch anyway and lose them?")) return;
    setDirty(false);
    navigate(`/chatbot/${next}${tab ? `/${tab}` : ""}`);
  }

  const ctx: ChatOutletContext = { setDirty };

  return (
    <div>
      <TargetBand target={current} />
      <div className="page-header" style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <h2 style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
          <Bot size={24} strokeWidth={2.25} /> Chatbot
        </h2>
        <Segmented<ChatStoreName>
          label="Store"
          value={storeOf(current)}
          options={[
            { value: "alpine", text: "Alpine Dryers" },
            { value: "cozy", text: "CozyWinters" },
          ]}
          onPick={(s) => switchTo(targetOf(s, environmentOf(current)))}
        />
        <Segmented<ChatEnvironment>
          label="Environment"
          value={environmentOf(current)}
          options={[
            { value: "live", text: "Live" },
            { value: "dev", text: "Test only" },
          ]}
          onPick={(e) => switchTo(targetOf(storeOf(current), e))}
        />
      </div>
      <nav aria-label="Chatbot sections" style={{ display: "flex", gap: 6, margin: "4px 0 14px", flexWrap: "wrap" }}>
        {TABS.map((t) => (
          <NavLink
            key={t.path}
            to={`/chatbot/${current}${t.path ? `/${t.path}` : ""}`}
            end
            onClick={(e) => {
              if (dirty && !window.confirm("You have unsaved changes on this screen. Leave anyway and lose them?")) e.preventDefault();
              else setDirty(false);
            }}
            style={({ isActive }) => ({
              padding: "6px 14px",
              borderRadius: 8,
              textDecoration: "none",
              fontWeight: 600,
              border: "1px solid var(--border)",
              background: isActive ? "var(--charcoal)" : "var(--panel)",
              color: isActive ? "var(--panel)" : "var(--text)",
            })}
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      {/* Keyed by target so nothing from the previous target can stay on screen under the new band. */}
      <Outlet key={current} context={ctx} />
    </div>
  );
}
