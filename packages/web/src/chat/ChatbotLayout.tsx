import { useEffect, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { Bot } from "lucide-react";
import { useAuth } from "../AuthContext";
import { EditModal } from "../components/EditModal";
import { environmentOf, isChatTarget, storeOf, targetOf, type ChatStoreName, type ChatTarget } from "./chatApi";
import { STORE_BG, TargetBand } from "./TargetBand";
import type { ChatOutletContext } from "./useChatTarget";

// The paths stay the same as before so saved links keep working; only the words people read changed.
const TABS = [
  { path: "", label: "Overview", hint: "What needs your attention, and how the chat is doing." },
  { path: "transcripts", label: "Chats", hint: "Read what visitors asked and what the bot said. Flag answers that were wrong." },
  { path: "answers", label: "Bot answers", hint: "Edit what the bot knows, try it in a test chat, then publish." },
  { path: "look", label: "Appearance", hint: "Colors, wording and shape of the chat window on the website." },
  { path: "settings", label: "Controls", hint: "Turn the chat on or off, how long chats are kept, and the spending cap." },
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
  options: { value: T; text: string; swatch?: string }[];
  onPick: (v: T) => void;
}) {
  return (
    <div>
      <span>{label}</span>
      <span role="group" aria-label={label} className="chat-seg">
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onPick(o.value)}>
            {o.swatch && (
              <span
                aria-hidden
                style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: o.swatch, marginRight: 6, verticalAlign: "baseline" }}
              />
            )}
            {o.text}
          </button>
        ))}
      </span>
    </div>
  );
}

export default function ChatbotLayout() {
  const { user } = useAuth();
  const { target } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [dirty, setDirty] = useState(false);
  // When a screen has unsaved edits, leaving asks first, in a window on the page (not the browser's plain pop-up).
  const [leave, setLeave] = useState<{ go: () => void } | null>(null);
  // Going to a live version asks first (going to the test copy is harmless, so it does not).
  const [toLive, setToLive] = useState<ChatTarget | null>(null);

  // Closing or reloading the browser tab with unsaved edits also asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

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
  const currentTab = TABS.find((t) => t.path === tab) ?? TABS[0];

  /** Runs the move now, or after the person confirms they are happy to lose their edits. */
  function move(go: () => void) {
    if (!dirty) {
      go();
      return;
    }
    setLeave({ go });
  }

  function switchTo(next: ChatTarget) {
    if (next === current) return;
    move(() => {
      setDirty(false);
      navigate(`/chatbot/${next}${tab ? `/${tab}` : ""}`);
    });
  }

  /** The "Switch to Live / Switch to Test" link in the band. Live asks first; Test does not. */
  function switchEnvironment() {
    const next = targetOf(storeOf(current), environmentOf(current) === "live" ? "dev" : "live");
    if (environmentOf(next) === "live") setToLive(next);
    else switchTo(next);
  }

  const ctx: ChatOutletContext = { setDirty };

  return (
    <div>
      <h2 style={{ display: "flex", alignItems: "center", gap: 8, margin: "0 0 10px" }}>
        <Bot size={24} strokeWidth={2.25} aria-hidden /> Chatbot
      </h2>
      <TargetBand target={current} onSwitchEnvironment={switchEnvironment}>
        <div className="chat-seg-row">
          <Segmented<ChatStoreName>
            label="Website"
            value={storeOf(current)}
            options={[
              { value: "alpine", text: "Alpine Dryers", swatch: STORE_BG.alpine },
              { value: "cozy", text: "CozyWinters", swatch: STORE_BG.cozy },
            ]}
            onPick={(s) => switchTo(targetOf(s, environmentOf(current)))}
          />
        </div>
      </TargetBand>
      <nav aria-label="Chatbot sections" className="chat-tabs">
        {TABS.map((t) => {
          const to = `/chatbot/${current}${t.path ? `/${t.path}` : ""}`;
          return (
            <NavLink
              key={t.path}
              to={to}
              end
              className={({ isActive }) => `chat-tab${isActive ? " active" : ""}`}
              onClick={(e) => {
                if (!dirty) return;
                e.preventDefault();
                move(() => {
                  setDirty(false);
                  navigate(to);
                });
              }}
            >
              {t.label}
            </NavLink>
          );
        })}
      </nav>
      <p className="chat-tab-hint">{currentTab.hint}</p>
      {/* Keyed by target so nothing from the previous target can stay on screen under the new band. */}
      <Outlet key={current} context={ctx} />

      {toLive && (
        <EditModal title={`Switch to ${storeOf(toLive) === "alpine" ? "Alpine Dryers" : "CozyWinters"} LIVE?`} onClose={() => setToLive(null)} width={460}>
          <p>
            You will be looking at real customer chats on the {storeOf(toLive) === "alpine" ? "Alpine Dryers" : "CozyWinters"} website, and
            anything you publish or change there goes to the live website.
          </p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" onClick={() => setToLive(null)} autoFocus>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                const next = toLive;
                setToLive(null);
                switchTo(next);
              }}
            >
              Switch to Live
            </button>
          </div>
        </EditModal>
      )}

      {leave && (
        <EditModal title="Leave without saving?" onClose={() => setLeave(null)} width={460}>
          <p>You have edits on this screen that are not saved. If you leave now they are lost.</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="primary" onClick={() => setLeave(null)} autoFocus>
              Keep editing
            </button>
            <button
              type="button"
              onClick={() => {
                const go = leave.go;
                setLeave(null);
                go();
              }}
            >
              Leave and lose my edits
            </button>
          </div>
        </EditModal>
      )}
    </div>
  );
}
