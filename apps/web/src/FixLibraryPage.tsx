/**
 * The fix library (M6): what went wrong and how it was avoided, from every
 * QA-approved DSAT across all sites. Search by words (any language) and filter
 * by category. No people's names: the lesson travels, not who it was about.
 *
 * Also exports <FixSuggestions>, used on the DSAT page: while a manager picks a
 * category, it shows how others handled the same issue.
 */
import { useEffect, useState } from "react";
import type { DsatCategory, Fix } from "@csat-pulse/shared";
import { fetchFixes } from "./api";
import { label, useLang, type Lang } from "./lang";
import { Link } from "./router";
import { useCategories } from "./ui";

export function FixLibraryPage() {
  const { lang } = useLang();
  const categories = useCategories();
  const [text, setText] = useState(""); // what's in the box
  const [q, setQ] = useState(""); // what we search for (follows the box after a short pause)
  const [driverId, setDriverId] = useState("");
  const [reasonId, setReasonId] = useState("");
  const [items, setItems] = useState<Fix[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Debounce: search 300 ms after the last key press, not on every letter
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);

  // The deepest category picked (a driver includes all its reasons, server-side)
  const categoryId = reasonId || driverId;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fetchFixes({ q, categoryId: categoryId ? Number(categoryId) : undefined, limit: 20 }, controller.signal)
      .then((page) => {
        setItems(page.items);
        setTotal(page.total);
        setCursor(page.nextCursor);
        setError(null);
      })
      .catch((e) => !controller.signal.aborted && setError((e as Error).message))
      .finally(() => !controller.signal.aborted && setLoading(false));
    return () => controller.abort();
  }, [q, categoryId]);

  async function loadMore() {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await fetchFixes({ q, categoryId: categoryId ? Number(categoryId) : undefined, limit: 20, cursor });
      setItems((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const drivers = (categories ?? []).filter((c) => c.level === 1);
  const reasons = (categories ?? []).filter((c) => c.level === 2 && String(c.parentId) === driverId);

  return (
    <section className="card">
      <h2>Fix library</h2>
      <p className="muted">
        Every DSAT review QA approved, from all sites: what went wrong, and how to avoid it. Names are left out, so search freely.
      </p>
      <div className="filters">
        <label className="grow">
          Search
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. refund, password reset, 返金" />
        </label>
        <label>
          Driver
          <select value={driverId} onChange={(e) => { setDriverId(e.target.value); setReasonId(""); }}>
            <option value="">All</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id}>{label(d, lang)}</option>
            ))}
          </select>
        </label>
        {reasons.length > 0 && (
          <label>
            Reason
            <select value={reasonId} onChange={(e) => setReasonId(e.target.value)}>
              <option value="">All</option>
              {reasons.map((r) => (
                <option key={r.id} value={r.id}>{label(r, lang)}</option>
              ))}
            </select>
          </label>
        )}
        <span className="muted">{loading ? "Searching…" : `${total.toLocaleString()} fixes`}</span>
      </div>

      {error && <p className="badge badge-down">{error}</p>}
      {!error && !loading && items.length === 0 && (
        <p className="muted">{q || categoryId ? "No fixes match. Try fewer words or another category." : "No approved DSAT reviews yet. They appear here once QA approves them."}</p>
      )}

      <div className="fixes">
        {items.map((f) => (
          <FixCard key={f.id} fix={f} />
        ))}
      </div>

      {cursor && (
        <p>
          <button type="button" onClick={loadMore} disabled={loading}>
            {loading ? "Loading…" : `Load more (${(total - items.length).toLocaleString()} left)`}
          </button>
        </p>
      )}
    </section>
  );
}

const pathText = (path: DsatCategory[], lang: Lang) => path.map((c) => label(c, lang)).join(" › ");

function FixCard({ fix }: { fix: Fix }) {
  const { lang } = useLang();
  return (
    <article className="fix">
      <div className="fix-head">
        <strong>{pathText(fix.categoryPath, lang) || "Uncategorised"}</strong>
        <span className="muted">
          {fix.product} · {fix.channel} · {fix.siteCode ?? "?"} · {fix.approvedAt.slice(0, 10)}
          {fix.controllable !== null && <> · {fix.controllable ? "agent-controllable" : "not agent-controllable"}</>}
        </span>
      </div>
      <p>
        <span className="fix-label">What went wrong</span> {fix.rootCause}
      </p>
      <p>
        <span className="fix-label">How to avoid it</span> {fix.coachingNote}
      </p>
      {/* Only for DSATs inside your own scope; others' cases stay private */}
      {fix.dsatId && <Link to={`/dsats/${fix.dsatId}`}>Open the DSAT</Link>}
    </article>
  );
}

/**
 * On the DSAT page: "how others fixed this", for the category being picked.
 * `onUse` copies a note into the coaching note box (the manager can then edit it).
 */
export function FixSuggestions({ categoryId, excludeId, onUse }: { categoryId: number | null; excludeId: number; onUse(note: string): void }) {
  const [items, setItems] = useState<Fix[] | null>(null);

  useEffect(() => {
    if (!categoryId) {
      setItems(null);
      return;
    }
    const controller = new AbortController();
    fetchFixes({ categoryId, limit: 10 }, controller.signal)
      .then((page) => {
        // Skip this DSAT itself and any tip already shown (same wording)
        const seen = new Set<string>();
        const unique = page.items.filter((f) => f.id !== excludeId && !seen.has(f.coachingNote) && seen.add(f.coachingNote));
        setItems(unique.slice(0, 3));
      })
      .catch(() => !controller.signal.aborted && setItems([]));
    return () => controller.abort();
  }, [categoryId, excludeId]);

  if (!items || items.length === 0) return null;
  return (
    <div className="suggestions">
      <div className="muted">How others handled this category (QA-approved):</div>
      <ul>
        {items.map((f) => (
          <li key={f.id}>
            <span>{f.coachingNote}</span>{" "}
            <button type="button" className="link-button" onClick={() => onUse(f.coachingNote)}>
              Use as a start
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
