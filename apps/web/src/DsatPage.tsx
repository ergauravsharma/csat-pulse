/**
 * One DSAT: the survey, the manager's analysis form, QA's review, and the
 * timeline. The API says what this user may do (detail.allowed), so the
 * page only shows the buttons that will work.
 */
import { useEffect, useState } from "react";
import { MIN_COACHING_NOTE, MIN_ROOT_CAUSE, type DsatCategory, type DsatDetail, type SaveDsat } from "@csat-pulse/shared";
import { ApiError, fetchDsat, reviewDsat, saveDsat, submitDsat } from "./api";
import { FixSuggestions } from "./FixLibraryPage";
import { SuggestionBox } from "./Suggestions";
import { timeAgo } from "./IngestionCard";
import { label, useLang, type Lang } from "./lang";
import { Link } from "./router";
import { StatusPill, useCategories } from "./ui";

/** Drivers an agent could usually have prevented: pre-selects "Yes" (same list as the API) */
const CONTROLLABLE_DRIVERS = ["agent_knowledge", "agent_soft_skills"];

const EVENT_TEXT: Record<string, string> = {
  created: "DSAT created",
  reopened: "Re-opened",
  withdrawn: "Withdrawn",
  started: "Work started",
  saved: "Saved",
  actioned: "Submitted for QA",
  qa_approved: "Approved by QA",
  qa_returned: "Returned by QA",
  email_queued: "Coaching email queued",
  email_sent: "Coaching email sent",
  email_failed: "Coaching email failed",
  email_skipped: "No coaching email",
};

export function DsatPage({ id }: { id: number }) {
  const [detail, setDetail] = useState<DsatDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    try {
      setDetail(await fetchDsat(id));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    setDetail(null);
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (error) {
    return (
      <section className="card">
        <p className="badge badge-down">{error}</p>
        <p>
          <Link to="/dsats">← Back to the queue</Link>
        </p>
      </section>
    );
  }
  if (!detail) return <p className="badge">Loading…</p>;

  return (
    <>
      <p>
        <Link to="/dsats">← Back to the queue</Link>
      </p>
      <SurveyCard d={detail} />
      {detail.status === "in_review" && detail.qaStatus === "returned" && detail.qaNote && (
        <section className="card card-alert">
          <h2>Returned by QA</h2>
          <p>{detail.qaNote}</p>
        </section>
      )}
      {detail.allowed.work ? <WorkForm d={detail} onChange={setDetail} onReload={reload} /> : <WorkSummary d={detail} />}
      {detail.allowed.review && <ReviewForm d={detail} onChange={setDetail} onReload={reload} />}
      <Timeline d={detail} />
    </>
  );
}

// ---------------------------------------------------------------------------

function SurveyCard({ d }: { d: DsatDetail }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>
          Case {d.caseId} · CSAT <span className={`csat-${d.csat}`}>{d.csat}</span>
        </h2>
        <StatusPill status={d.status} qaStatus={d.qaStatus} />
      </div>
      <blockquote className="verbatim">{d.comment ?? <span className="muted">The customer left no comment.</span>}</blockquote>
      <dl className="facts">
        <Fact k="Agent" v={d.agentName ?? d.agentId} />
        <Fact k="Manager" v={d.managerName ?? "-"} />
        <Fact k="Site" v={d.siteCode ?? "?"} />
        <Fact k="Product" v={d.product} />
        <Fact k="Channel" v={d.channel} />
        <Fact k="Language" v={d.language === "ja" ? "Japanese" : "English"} />
        <Fact k="Effort (CES)" v={`${d.ces} / 7`} />
        <Fact k="Resolved first time" v={d.fcr ? "Yes" : "No"} />
        <Fact k="Surveyed" v={`${new Date(d.respondedAt).toLocaleString()} (${timeAgo(d.respondedAt)})`} />
        <Fact k="Surveys for this case" v={String(d.submissions)} />
      </dl>
    </section>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The manager's form
// ---------------------------------------------------------------------------

/** Active children of a parent (or the drivers when parentId is null), in order */
function childrenOf(all: DsatCategory[], parentId: number | null): DsatCategory[] {
  return all.filter((c) => c.parentId === parentId && c.active).sort((a, b) => a.sortOrder - b.sortOrder);
}

function WorkForm({ d, onChange, onReload }: { d: DsatDetail; onChange(d: DsatDetail): void; onReload(): void }) {
  const { lang } = useLang();
  const categories = useCategories();
  // The picked path: [driver id, reason id, sub-reason id], as deep as chosen
  const [path, setPath] = useState<number[]>(d.categoryPath.map((c) => c.id));
  const [controllable, setControllable] = useState<boolean | null>(d.controllable);
  const [rootCause, setRootCause] = useState(d.rootCause ?? "");
  const [coachingNote, setCoachingNote] = useState(d.coachingNote ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ message: string; details: string[]; conflict: boolean } | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const categoryId = path.length ? path[path.length - 1]! : null;

  /** Only what changed since the page loaded, so the timeline says exactly what was edited */
  function changes(): Omit<SaveDsat, "version"> {
    const c: Omit<SaveDsat, "version"> = {};
    if (categoryId !== d.categoryId) c.categoryId = categoryId;
    if (controllable !== d.controllable) c.controllable = controllable;
    if (rootCause.trim() !== (d.rootCause ?? "")) c.rootCause = rootCause;
    if (coachingNote.trim() !== (d.coachingNote ?? "")) c.coachingNote = coachingNote;
    return c;
  }
  const dirty = Object.keys(changes()).length > 0;

  function pick(level: number, value: string) {
    const next = path.slice(0, level); // keep the levels above, drop the ones below
    if (value) next.push(Number(value));
    setPath(next);
    // Picking a driver pre-fills "could the agent have prevented it?" (still editable)
    if (level === 0 && value && controllable === null && categories) {
      const driver = categories.find((c) => c.id === Number(value));
      if (driver) setControllable(CONTROLLABLE_DRIVERS.includes(driver.code));
    }
  }

  async function run(action: () => Promise<DsatDetail>) {
    setBusy(true);
    setProblem(null);
    try {
      const updated = await action();
      onChange(updated);
      setSavedAt(new Date().toLocaleTimeString());
    } catch (e) {
      const err = e as ApiError;
      setProblem({ message: err.message, details: err.details ?? [], conflict: err.status === 409 });
    } finally {
      setBusy(false);
    }
  }

  const save = () => run(() => saveDsat(d.id, { version: d.version, ...changes() }));

  // Submit = save any edits first (getting the new version), then submit with that version.
  // Keep the saved version straight away: if the submit is then refused (e.g. the
  // coaching note is too short), the NEXT try must start from the new version,
  // or it would be wrongly rejected as "someone else changed this" (409).
  const submit = () =>
    run(async () => {
      let latest = d;
      if (dirty) {
        latest = await saveDsat(d.id, { version: d.version, ...changes() });
        onChange(latest);
      }
      return submitDsat(d.id, latest.version);
    });

  if (!categories) return <section className="card"><p className="badge">Loading categories…</p></section>;

  // One select per level: drivers, then the chosen driver's reasons, then sub-reasons
  const levels: { options: DsatCategory[]; title: string }[] = [{ options: childrenOf(categories, null), title: "Driver" }];
  if (path[0]) levels.push({ options: childrenOf(categories, path[0]), title: "Reason" });
  if (path[1] && childrenOf(categories, path[1]).length) levels.push({ options: childrenOf(categories, path[1]), title: "Sub-reason (optional)" });

  return (
    <section className="card">
      <h2>Your analysis</h2>
      <div className="form">
        {/* M7: rules + AI suggestion. "Use this" fills the picker below, nothing is saved until you save */}
        <SuggestionBox
          dsatId={d.id}
          currentCategoryId={categoryId}
          onUse={(s) => {
            setPath(s.categoryPath.map((c) => c.id));
            if (controllable === null && s.driver) setControllable(CONTROLLABLE_DRIVERS.includes(s.driver));
          }}
        />
        <div className="category-picker">
          {levels.map((lvl, i) => (
            <label key={lvl.title}>
              {lvl.title}
              <select value={path[i] ?? ""} onChange={(e) => pick(i, e.target.value)}>
                <option value="">Choose…</option>
                {lvl.options.map((c) => (
                  <option key={c.id} value={c.id}>
                    {label(c, lang)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>

        <fieldset className="radio-row">
          <legend>Could the agent have prevented it?</legend>
          <label>
            <input type="radio" checked={controllable === true} onChange={() => setControllable(true)} /> Yes, agent-controllable
          </label>
          <label>
            <input type="radio" checked={controllable === false} onChange={() => setControllable(false)} /> No (product, policy, process…)
          </label>
        </fieldset>

        <label>
          Root cause: what actually went wrong?
          <textarea rows={3} value={rootCause} onChange={(e) => setRootCause(e.target.value)} placeholder="e.g. The renewal was charged twice after a payment retry." />
          <Counter text={rootCause} min={MIN_ROOT_CAUSE} />
        </label>
        <label>
          Coaching note: what will the agent (or team) do differently?
          <textarea rows={3} value={coachingNote} onChange={(e) => setCoachingNote(e.target.value)} placeholder="e.g. Check the billing history before saying a refund isn't possible." />
          <Counter text={coachingNote} min={MIN_COACHING_NOTE} />
        </label>
        {/* M6: approved coaching from the fix library for the picked category. "Use" adds it to the box (never replaces what's typed) */}
        <FixSuggestions
          categoryId={categoryId}
          excludeId={d.id}
          onUse={(note) => setCoachingNote((current) => (current.trim() ? `${current.trim()}\n${note}` : note))}
        />

        {problem && (
          <div className="badge badge-down">
            {problem.message}
            {problem.details.length > 0 && (
              <ul>
                {problem.details.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            )}
            {problem.conflict && (
              <button type="button" className="link-button" onClick={onReload}>
                Reload the latest version
              </button>
            )}
          </div>
        )}

        <div className="button-row">
          <button type="button" className="secondary" onClick={save} disabled={busy || !dirty}>
            Save draft
          </button>
          <button type="button" onClick={submit} disabled={busy}>
            {busy ? "Working…" : "Submit for QA"}
          </button>
          {savedAt && !dirty && <span className="muted">Saved at {savedAt}</span>}
          {dirty && <span className="muted">Unsaved changes</span>}
        </div>
      </div>
    </section>
  );
}

function Counter({ text, min }: { text: string; min: number }) {
  const n = text.trim().length;
  return <span className={`counter ${n < min ? "short" : ""}`}>{n < min ? `${min - n} more characters needed` : "✓"}</span>;
}

/** Read-only view of the analysis (viewers, QA, or once actioned) */
function WorkSummary({ d }: { d: DsatDetail }) {
  const { lang } = useLang();
  const pathText = (path: DsatCategory[], l: Lang) => path.map((c) => label(c, l)).join(" › ");
  if (d.status === "open") {
    return (
      <section className="card">
        <h2>Analysis</h2>
        <p className="muted">Not started yet. The manager ({d.managerName ?? "unassigned"}) works this DSAT.</p>
      </section>
    );
  }
  return (
    <section className="card">
      <h2>Analysis</h2>
      <dl className="facts facts-wide">
        <Fact k="Category" v={d.categoryPath.length ? pathText(d.categoryPath, lang) : "-"} />
        <Fact k="Agent-controllable" v={d.controllable === null ? "-" : d.controllable ? "Yes" : "No"} />
        <Fact k="Root cause" v={d.rootCause ?? "-"} />
        <Fact k="Coaching note" v={d.coachingNote ?? "-"} />
        {d.actionedBy && <Fact k="Submitted by" v={`${d.actionedBy.name}, ${d.actionedAt ? timeAgo(d.actionedAt) : ""}`} />}
        {d.qaStatus === "approved" && d.qaBy && <Fact k="Approved by" v={`${d.qaBy.name}${d.qaNote ? `: "${d.qaNote}"` : ""}`} />}
      </dl>
    </section>
  );
}

// ---------------------------------------------------------------------------
// QA
// ---------------------------------------------------------------------------

function ReviewForm({ d, onChange, onReload }: { d: DsatDetail; onChange(d: DsatDetail): void; onReload(): void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ message: string; conflict: boolean } | null>(null);

  async function decide(decision: "approve" | "return") {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await reviewDsat(d.id, { version: d.version, decision, note: note || undefined }));
    } catch (e) {
      const err = e as ApiError;
      setProblem({ message: err.message, conflict: err.status === 409 });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>QA review</h2>
      <p className="muted">Check the category, root cause and coaching note above. Approve, or send it back with what needs changing.</p>
      <label className="form">
        Note (needed when sending back)
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {problem && (
        <p className="badge badge-down">
          {problem.message}{" "}
          {problem.conflict && (
            <button type="button" className="link-button" onClick={onReload}>
              Reload
            </button>
          )}
        </p>
      )}
      <div className="button-row">
        <button type="button" onClick={() => decide("approve")} disabled={busy}>
          Approve
        </button>
        <button type="button" className="secondary" onClick={() => decide("return")} disabled={busy}>
          Send back to manager
        </button>
      </div>
    </section>
  );
}

function Timeline({ d }: { d: DsatDetail }) {
  return (
    <section className="card">
      <h2>Timeline</h2>
      <ul className="timeline">
        {d.events.map((e) => (
          <li key={e.id}>
            <span className="run-time" title={new Date(e.createdAt).toLocaleString()}>
              {timeAgo(e.createdAt)}
            </span>{" "}
            <strong>{EVENT_TEXT[e.action] ?? e.action}</strong> by {e.userName ?? "the system"}
            {e.note && <span className="muted">: {e.note}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
