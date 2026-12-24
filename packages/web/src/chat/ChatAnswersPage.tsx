import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { EditModal } from "../components/EditModal";
import { ErrorBanner } from "../components/ErrorBanner";
import { InfoBanner } from "../components/InfoBanner";
import { formatEastern } from "../lib/format";
import { ConfirmTargetModal } from "./ConfirmTargetModal";
import { chatApi, ChatApiError, environmentOf, storeOf, targetLabel, CHAT_TARGETS, type ChatTarget, type ContentResponse, type EditableContent, type VersionRow } from "./chatApi";
import { diffContent, linesToText, parseContent, textToLines } from "./contentDiff";
import { DiffView } from "./DiffView";
import { TestChatCard } from "./TestChatCard";
import { useChatOutlet, useChatTarget } from "./useChatTarget";

type Pending =
  | { kind: "publish"; versionId: string }
  | { kind: "restore"; version: VersionRow; content: EditableContent }
  | null;

export default function ChatAnswersPage() {
  const target = useChatTarget();
  const { setDirty } = useChatOutlet();
  const live = environmentOf(target) === "live";
  const label = targetLabel(target);
  const [data, setData] = useState<ContentResponse | null>(null);
  const [work, setWork] = useState<EditableContent | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [copyFrom, setCopyFrom] = useState<ChatTarget | "">("");
  const fileInput = useRef<HTMLInputElement | null>(null);

  async function load() {
    try {
      const r = await chatApi.content(target);
      setData(r);
      const start = parseContent((r.draft ?? r.published)?.content);
      setWork(start);
      setSaved(JSON.stringify(start));
      setNote("");
      setDirty(false);
      setError(null);
    } catch (e) {
      setError(e instanceof ChatApiError ? e.message : "Could not load the answers.");
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const dirty = !!work && JSON.stringify(work) !== saved;
  useEffect(() => setDirty(dirty), [dirty, setDirty]);

  const published = useMemo(() => (data?.published ? parseContent(data.published.content) : null), [data]);
  const draftContent = useMemo(() => (data?.draft ? parseContent(data.draft.content) : null), [data]);
  const draftChanges = useMemo(() => (draftContent ? diffContent(published, draftContent) : []), [published, draftContent]);
  const draftIsNewer = !!data?.draft && (!data.published || data.draft.createdAt > data.published.createdAt);

  if (error && !data) return <ErrorBanner message={error} />;
  if (!data || !work) return <div>Loading...</div>;

  const update = (patch: Partial<EditableContent>) => setWork({ ...work, ...patch });
  const approved = work.approvedAnswers ?? [];

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  /** Reads a chosen Replit knowledge file in the browser and sends it to be saved as a draft (never published). */
  async function importFile(file: File) {
    await run(async () => {
      let knowledge: unknown;
      try {
        knowledge = JSON.parse(await file.text());
      } catch {
        throw new Error("That file is not valid JSON. Choose the alpine-knowledge.json file from the Replit export.");
      }
      const r = await chatApi.importReplit(target, knowledge);
      const phones = r.phoneNumbersToConfirm.length > 0 ? ` Check these phone numbers before going live: ${r.phoneNumbersToConfirm.join(", ")}.` : "";
      setNotice(`Imported ${r.counts.products} products, ${r.counts.faqs} questions, ${r.counts.dataSheet} facts and ${r.counts.competitor} competitor lines into a draft. ${r.changes.length > 0 ? `${r.changes.length} old phone number${r.changes.length === 1 ? "" : "s"} replaced. ` : ""}Review it, try it in the test box, then publish.${phones}`);
      await load();
    });
  }

  async function saveDraft() {
    await run(async () => {
      await chatApi.saveDraft(target, work!, note);
      setNotice("Draft saved. The bot is not using it yet; publish it when you are happy.");
      await load();
    });
  }

  async function publish(versionId: string, typed: string) {
    await chatApi.publish(target, versionId, typed);
    setPending(null);
    setNotice(`Published to ${label}. The bot uses these answers on its next message.`);
    await load();
  }

  async function restore(version: VersionRow, typed: string) {
    await chatApi.restore(target, version.id, typed);
    setPending(null);
    setNotice(`Restored the version from ${formatEastern(version.createdAt)} on ${label}.`);
    await load();
  }

  const publishButtonText = `Publish to ${label}`;
  const otherStoreTargets = CHAT_TARGETS.filter((t) => storeOf(t) !== storeOf(target));

  return (
    <div>
      {error && <ErrorBanner message={error} />}
      {notice && <InfoBanner message={notice} />}

      <div className="card">
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>What the bot says on {label}</h3>
          <span className={`pill ${data.published ? "clean" : "blocked"}`}>{data.published ? `Published ${formatEastern(data.published.createdAt)} by ${data.published.createdBy}` : "Nothing published yet"}</span>
          {data.draft && <span className={`pill ${draftIsNewer ? "warning" : "unchanged"}`}>Draft saved {formatEastern(data.draft.createdAt)} by {data.draft.createdBy}</span>}
        </div>
        <ol className="chat-steps" aria-label="How changes reach visitors">
          <li className={dirty ? "current" : "done"}>1. Edit below, then save a draft</li>
          <li className={draftIsNewer && !dirty ? "current" : ""}>2. Try the draft in the test chat</li>
          <li className={draftIsNewer && !dirty ? "current" : ""}>3. Publish it</li>
        </ol>
        <p style={{ color: "var(--muted)", marginBottom: 0 }}>
          A draft never changes what the bot says; publishing does. The bot's fixed rules (stay neutral about competitors, never invent specs or prices, the phone number, how links are written) are locked and are not edited here.
        </p>
      </div>

      <TestChatCard target={target} draftSavedAt={data.draft?.createdAt ?? null} publishedAt={data.published?.createdAt ?? null} dirty={dirty} />

      {draftIsNewer && draftContent && (
        <div className="card">
          <h3>Your saved draft, compared with what is published</h3>
          <p style={{ marginTop: 0, color: "var(--muted)" }}>Try it in the test chat above. When you are happy, press {publishButtonText} at the bottom of the page.</p>
          <DiffView changes={draftChanges} emptyText="The saved draft is the same as what is published." />
        </div>
      )}

      <Section title="Approved answers" hint={`${approved.length} saved. Exact wording for specific questions. Use this when the bot got something wrong.`} defaultOpen>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" onClick={() => update({ approvedAnswers: [...approved, { question: "", answer: "" }] })}><Plus size={14} aria-hidden /> Add an approved answer</button>
        </div>
        {approved.length === 0 && <p style={{ color: "var(--muted)" }}>None yet. When a chat shows a wrong answer, add the right wording here.</p>}
        {approved.map((f, i) => (
          <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 2fr auto", gap: 8, marginTop: 10, alignItems: "start" }}>
            <textarea aria-label={`Approved answer ${i + 1} question`} rows={3} placeholder="When someone asks..." value={f.question} onChange={(e) => update({ approvedAnswers: approved.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)) })} style={{ font: "inherit" }} />
            <textarea aria-label={`Approved answer ${i + 1} answer`} rows={3} placeholder="Answer with..." value={f.answer} onChange={(e) => update({ approvedAnswers: approved.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)) })} style={{ font: "inherit" }} />
            <button type="button" aria-label={`Remove approved answer ${i + 1}`} onClick={() => update({ approvedAnswers: approved.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
          </div>
        ))}
      </Section>

      <Section title="Common questions" hint={`${work.faqs.length} saved. General questions and answers the bot can draw from.`} defaultOpen>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" onClick={() => update({ faqs: [...work.faqs, { q: "", a: "" }] })}><Plus size={14} aria-hidden /> Add a question</button>
        </div>
        {work.faqs.map((f, i) => (
          <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 2fr auto", gap: 8, marginTop: 10, alignItems: "start" }}>
            <textarea aria-label={`FAQ ${i + 1} question`} rows={3} placeholder="Question" value={f.q} onChange={(e) => update({ faqs: work.faqs.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)) })} style={{ font: "inherit" }} />
            <textarea aria-label={`FAQ ${i + 1} answer`} rows={3} placeholder="Answer" value={f.a} onChange={(e) => update({ faqs: work.faqs.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)) })} style={{ font: "inherit" }} />
            <button type="button" aria-label={`Remove FAQ ${i + 1}`} onClick={() => update({ faqs: work.faqs.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
          </div>
        ))}
      </Section>

      <Section title="Company and product facts" hint={`${work.dataSheet.filter((l) => l.trim()).length} lines. Facts about the company and product line, one per line.`}>
        <textarea aria-label="Company and product facts, one per line" rows={8} value={linesToText(work.dataSheet)} onChange={(e) => update({ dataSheet: e.target.value.split("\n") })} onBlur={() => update({ dataSheet: textToLines(linesToText(work.dataSheet)) })} style={{ width: "100%", font: "inherit" }} />
      </Section>

      <Section title="Competitor and price wording" hint={`${work.competitor.filter((l) => l.trim()).length} lines. How to talk about competitors and prices, one per line.`}>
        <p style={{ marginTop: 0, color: "var(--muted)" }}>The bot must stay neutral about competitors; the locked rules enforce that.</p>
        <textarea aria-label="Competitor and price wording, one per line" rows={8} value={linesToText(work.competitor)} onChange={(e) => update({ competitor: e.target.value.split("\n") })} onBlur={() => update({ competitor: textToLines(linesToText(work.competitor)) })} style={{ width: "100%", font: "inherit" }} />
      </Section>

      <Section title="Products" hint={`${work.products.length} products. Read only for now.`}>
        <p style={{ marginTop: 0, color: "var(--muted)" }}>
          Kept exactly as they are when you save. Editing products here comes later, when names, prices and links are filled in from the Miva store automatically.
        </p>
        {work.products.length > 0 && (
          <div className="table-scroll" style={{ maxHeight: 220 }}>
            <table>
              <thead><tr><th>Name</th><th>Code</th><th>Category</th><th>Price</th></tr></thead>
              <tbody>
                {work.products.map((p) => (
                  <tr key={p.code}><td>{p.name}</td><td>{p.code}</td><td>{p.category}</td><td>${p.price}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <details className="chat-more">
        <summary>More tools: start from another website's answers, or import the old Replit file</summary>
        <div className="card" style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 12 }}>
          <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <select aria-label="Copy answers from the other website" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value as ChatTarget | "")}>
              <option value="">Start from the other website's published answers...</option>
              {otherStoreTargets.map((t) => <option key={t} value={t}>{targetLabel(t)}</option>)}
            </select>
            <button type="button" disabled={!copyFrom || busy || dirty} title={dirty ? "Save or undo your edits first" : "Saves a draft only; nothing is published"} onClick={() => copyFrom && void run(async () => { await chatApi.copyFrom(target, copyFrom); setCopyFrom(""); setNotice(`Copied the published answers of ${targetLabel(copyFrom)} into a draft here. Review it, then publish.`); await load(); })}>
              Copy as a draft
            </button>
          </span>
          <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              aria-label="Replit knowledge file"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void importFile(f);
              }}
            />
            <button type="button" disabled={busy || dirty} title={dirty ? "Save or undo your edits first" : "Saves a draft only; nothing is published"} onClick={() => fileInput.current?.click()}>
              Import from a Replit file...
            </button>
            <span style={{ color: "var(--muted)" }}>Choose the old bot's alpine-knowledge.json. It becomes a draft for {label}; your current draft stays in the version history.</span>
          </span>
        </div>
      </details>

      <Section title="Version history" hint={`${data.versions.length} versions. Restore an older published version if needed.`}>
        <div className="table-scroll">
          <table>
            <thead><tr><th style={{ width: 170 }}>When</th><th style={{ width: 100 }}>Kind</th><th style={{ width: 200 }}>Who</th><th>Note</th><th style={{ width: 120 }} /></tr></thead>
            <tbody>
              {data.versions.length === 0 && <tr><td colSpan={5} style={{ color: "var(--muted)" }}>No versions yet. Save a draft to create the first one.</td></tr>}
              {data.versions.map((v) => (
                <tr key={v.id}>
                  <td>{formatEastern(v.createdAt)}</td>
                  <td><span className={`pill ${v.status === "published" ? "clean" : "unchanged"}`}>{v.status === "published" ? "Published" : "Draft"}</span></td>
                  <td>{v.createdBy}</td>
                  <td>{v.note}</td>
                  <td>
                    {v.status === "published" && v.id !== data.published?.id && (
                      <button type="button" disabled={busy || dirty} onClick={() => void run(async () => {
                        const full = await chatApi.version(target, v.id);
                        setPending({ kind: "restore", version: v, content: parseContent(full.content) });
                      })}>Restore</button>
                    )}
                    {v.id === data.published?.id && <span style={{ color: "var(--muted)" }}>In use</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="chat-actionbar" role="region" aria-label="Save and publish">
        <input type="text" className="grow" aria-label="What changed (optional)" placeholder="What changed? (optional note)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        <button type="button" disabled={!dirty || busy} onClick={() => { setWork(parseContent(saved)); }}>Undo my edits</button>
        <button type="button" className={dirty ? "primary" : ""} disabled={!dirty || busy} onClick={() => void saveDraft()}>Save draft</button>
        <button
          type="button"
          className={!dirty && draftIsNewer ? "primary" : ""}
          disabled={busy || dirty || !draftIsNewer}
          title={dirty ? "Save your edits as a draft first" : !draftIsNewer ? "There is no unpublished draft" : undefined}
          onClick={() => data.draft && setPending({ kind: "publish", versionId: data.draft.id })}
        >
          {publishButtonText}
        </button>
        {dirty && <span style={{ color: "var(--amber)", flexBasis: "100%" }}>You have unsaved edits. Save a draft, then publish.</span>}
      </div>

      {pending?.kind === "publish" && (
        <PublishModal
          target={target}
          live={live}
          changes={draftChanges}
          actionLabel={publishButtonText}
          onClose={() => setPending(null)}
          onConfirm={(typed) => publish(pending.versionId, typed)}
        />
      )}
      {pending?.kind === "restore" && (
        <PublishModal
          target={target}
          live={live}
          title={`Restore the version from ${formatEastern(pending.version.createdAt)}`}
          intro={<>This makes that older version the one the bot uses on {label}. Compared with what is in use now:</>}
          changes={diffContent(published, pending.content)}
          actionLabel={`Restore on ${label}`}
          onClose={() => setPending(null)}
          onConfirm={(typed) => restore(pending.version, typed)}
        />
      )}
    </div>
  );
}

function PublishModal({
  target,
  live,
  changes,
  actionLabel,
  title,
  intro,
  onClose,
  onConfirm,
}: {
  target: ChatTarget;
  live: boolean;
  changes: ReturnType<typeof diffContent>;
  actionLabel: string;
  title?: string;
  intro?: React.ReactNode;
  onClose: () => void;
  onConfirm: (typed: string) => Promise<void>;
}) {
  const label = targetLabel(target);
  const body = (
    <>
      <p style={{ marginTop: 0 }}>{intro ?? <>This changes what the bot says on {label}. Here is exactly what changes:</>}</p>
      <DiffView changes={changes} emptyText="No differences from what is in use now." />
    </>
  );
  if (live) {
    return <ConfirmTargetModal target={target} title={title ?? actionLabel} description={body} actionLabel={actionLabel} onClose={onClose} onConfirm={onConfirm} />;
  }
  return <PlainConfirm title={title ?? actionLabel} body={body} actionLabel={actionLabel} onClose={onClose} onConfirm={() => onConfirm("")} />;
}

function PlainConfirm({ title, body, actionLabel, onClose, onConfirm }: { title: string; body: React.ReactNode; actionLabel: string; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <EditModal title={title} onClose={onClose} width={640}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
        {body}
        {error && <ErrorBanner message={error} />}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="primary" disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); setBusy(false); } }}>
            {busy ? "Working..." : actionLabel}
          </button>
        </div>
      </div>
    </EditModal>
  );
}

/** A card that opens and closes, with its name and a one-line summary always visible. */
function Section({ title, hint, defaultOpen, children }: { title: string; hint: string; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <details className="card chat-section" open={defaultOpen}>
      <summary>
        <h3>{title}</h3>
        <span className="chat-section-hint">{hint}</span>
      </summary>
      <div className="chat-section-body">{children}</div>
    </details>
  );
}
