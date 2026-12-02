/**
 * Admin: the DSAT category tree. Rename (English + Japanese), switch reasons
 * on/off, add reasons and sub-reasons. Nothing is ever deleted, so DSATs
 * already filed under a category keep their labels.
 */
import { useEffect, useState } from "react";
import type { DsatCategory } from "@csat-pulse/shared";
import { createCategory, fetchCategories, updateCategory } from "./api";
import { refreshCategories } from "./ui";

export function CategoriesPage() {
  const [all, setAll] = useState<DsatCategory[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setAll(await fetchCategories(true));
      refreshCategories(); // other pages will fetch the new tree
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    load();
  }, []);

  if (error) return <p className="badge badge-down">{error}</p>;
  if (!all) return <p className="badge">Loading…</p>;

  const childrenOf = (parentId: number | null) => all.filter((c) => c.parentId === parentId).sort((a, b) => a.sortOrder - b.sortOrder);

  /** Draw a category, then its children indented below (recursion: the function calls itself) */
  function renderNode(c: DsatCategory) {
    return (
      <li key={c.id}>
        <CategoryRow c={c} onSaved={load} />
        <ul className="tree">
          {childrenOf(c.id).map(renderNode)}
          {c.level < 3 && (
            <li>
              <AddChild parent={c} onAdded={load} />
            </li>
          )}
        </ul>
      </li>
    );
  }

  return (
    <section className="card">
      <h2>DSAT categories</h2>
      <p className="muted">
        Driver › reason › sub-reason. The 7 drivers are fixed (reports use them); rename them, and add or switch off the reasons under them.
        Switched-off categories disappear from the form but stay on DSATs that already use them.
      </p>
      <ul className="tree tree-root">{childrenOf(null).map(renderNode)}</ul>
    </section>
  );
}

function CategoryRow({ c, onSaved }: { c: DsatCategory; onSaved(): void }) {
  const [en, setEn] = useState(c.labelEn);
  const [ja, setJa] = useState(c.labelJa);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = en !== c.labelEn || ja !== c.labelJa;

  async function save(body: Parameters<typeof updateCategory>[1]) {
    setBusy(true);
    setError(null);
    try {
      await updateCategory(c.id, body);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`cat-row level-${c.level} ${c.active ? "" : "cat-off"}`}>
      <input value={en} onChange={(e) => setEn(e.target.value)} aria-label="English label" />
      <input value={ja} onChange={(e) => setJa(e.target.value)} aria-label="Japanese label" lang="ja" />
      <code className="muted cat-code" title={c.code}>{c.code}</code>
      {/* Buttons share one fixed-width column, so they stay on the row at any depth */}
      <span className="cat-actions">
        {changed && (
          <button type="button" disabled={busy} onClick={() => save({ labelEn: en, labelJa: ja })}>
            Save
          </button>
        )}
        {c.level > 1 && (
          <button type="button" className="secondary" disabled={busy} onClick={() => save({ active: !c.active })}>
            {c.active ? "Switch off" : "Switch on"}
          </button>
        )}
      </span>
      {error && <span className="badge badge-down cat-error">{error}</span>}
    </div>
  );
}

function AddChild({ parent, onAdded }: { parent: DsatCategory; onAdded(): void }) {
  const [open, setOpen] = useState(false);
  const [en, setEn] = useState("");
  const [ja, setJa] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setError(null);
    try {
      await createCategory({ parentId: parent.id, labelEn: en, labelJa: ja });
      setEn("");
      setJa("");
      setOpen(false);
      onAdded();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!open) {
    return (
      <button type="button" className="link-button" onClick={() => setOpen(true)}>
        + Add {parent.level === 1 ? "reason" : "sub-reason"}
      </button>
    );
  }
  return (
    <div className="cat-row">
      <input placeholder="English" value={en} onChange={(e) => setEn(e.target.value)} />
      <input placeholder="日本語" value={ja} onChange={(e) => setJa(e.target.value)} lang="ja" />
      <span />
      <span className="cat-actions">
        <button type="button" onClick={add} disabled={en.trim().length < 2 || ja.trim().length < 1}>
          Add
        </button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </span>
      {error && <span className="badge badge-down cat-error">{error}</span>}
    </div>
  );
}
