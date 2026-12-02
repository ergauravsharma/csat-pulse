/**
 * The DSAT queue: tabs (To do / Waiting for QA / Approved / Withdrawn) with
 * counts, a driver filter, oldest-first sorting for working a backlog, and
 * "Load more" paging. Managers see their team; site roles their site.
 */
import { useEffect, useState } from "react";
import { WORK_ROLES, type DsatCounts, type DsatListItem, type DsatTab, type MeResponse } from "@csat-pulse/shared";
import { fetchDsatCounts, fetchDsats } from "./api";
import { label, useLang } from "./lang";
import { navigate } from "./router";
import { AskAiForQueue } from "./Suggestions";
import { ageDays, StatusPill, useCategories } from "./ui";

const TABS: { key: DsatTab; title: string }[] = [
  { key: "todo", title: "To do" },
  { key: "waitingQa", title: "Waiting for QA" },
  { key: "approved", title: "Approved" },
  { key: "withdrawn", title: "Withdrawn" },
];

export function QueuePage({ me }: { me: MeResponse }) {
  const { lang } = useLang();
  const categories = useCategories();
  // QA starts on what's waiting for them; everyone else on their to-do list
  const [tab, setTab] = useState<DsatTab>(me.user.role === "qa" ? "waitingQa" : "todo");
  const [driver, setDriver] = useState("");
  const [sort, setSort] = useState<"oldest" | "newest">("oldest");
  const [items, setItems] = useState<DsatListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [counts, setCounts] = useState<DsatCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Reload page 1 whenever the tab or a filter changes
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    Promise.all([fetchDsats({ tab, driver, sort, limit: 25 }, controller.signal), fetchDsatCounts(controller.signal)])
      .then(([page, c]) => {
        setItems(page.items);
        setTotal(page.total);
        setCursor(page.nextCursor);
        setCounts(c);
        setError(null);
      })
      .catch((e) => !controller.signal.aborted && setError((e as Error).message))
      .finally(() => !controller.signal.aborted && setLoading(false));
    return () => controller.abort();
  }, [tab, driver, sort]);

  async function loadMore() {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await fetchDsats({ tab, driver, sort, limit: 25, cursor });
      setItems((prev) => [...prev, ...page.items]); // add to the end, keep what's shown
      setCursor(page.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const drivers = (categories ?? []).filter((c) => c.level === 1);
  const driverLabel = (code: string | null) => {
    const c = drivers.find((d) => d.code === code);
    return c ? label(c, lang) : "-";
  };

  return (
    <>
      <section className="card">
        <div className="tabs">
          {TABS.map((t) => (
            <button key={t.key} type="button" className={`tab ${tab === t.key ? "tab-on" : ""}`} onClick={() => setTab(t.key)}>
              {t.title}
              {counts && <span className="tab-count">{counts[t.key].toLocaleString()}</span>}
            </button>
          ))}
        </div>
        {tab === "todo" && counts && counts.returned > 0 && (
          <p className="notice">
            {counts.returned} DSAT{counts.returned === 1 ? " was" : "s were"} returned by QA and need{counts.returned === 1 ? "s" : ""} another look.
          </p>
        )}

        <div className="filters">
          <label>
            Driver
            <select value={driver} onChange={(e) => setDriver(e.target.value)}>
              <option value="">All</option>
              {drivers.map((d) => (
                <option key={d.code} value={d.code}>
                  {label(d, lang)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Order
            <select value={sort} onChange={(e) => setSort(e.target.value as "oldest" | "newest")}>
              <option value="oldest">Oldest first</option>
              <option value="newest">Newest first</option>
            </select>
          </label>
          <span className="muted">
            {total.toLocaleString()} DSATs · {me.scopeLabel}
          </span>
          {/* M7: one AI call for the 20 oldest DSATs on the to-do list */}
          {tab === "todo" && WORK_ROLES.includes(me.user.role) && <AskAiForQueue />}
        </div>

        {error && <p className="badge badge-down">{error}</p>}
        {!error && items.length === 0 && !loading && <p className="muted">Nothing here.</p>}

        {items.length > 0 && (
          <div className="table-wrap">
            <table className="dsat-table clickable">
              <thead>
                <tr>
                  <th>Age</th>
                  <th>Status</th>
                  {me.user.role !== "manager" && <th>Manager</th>}
                  <th>Agent</th>
                  <th>Product</th>
                  <th>CSAT</th>
                  <th>Driver</th>
                  <th>Comment</th>
                </tr>
              </thead>
              <tbody>
                {items.map((d) => (
                  // The whole row opens the DSAT
                  <tr key={d.id} onClick={() => navigate(`/dsats/${d.id}`)}>
                    <td className="nowrap">{ageDays(d.respondedAt)} d</td>
                    <td className="nowrap">
                      <StatusPill status={d.status} qaStatus={d.qaStatus} />
                    </td>
                    {me.user.role !== "manager" && <td className="nowrap">{d.managerName ?? "-"}</td>}
                    <td className="nowrap">{d.agentName ?? d.agentId}</td>
                    <td className="nowrap">{d.product}</td>
                    <td className={`csat csat-${d.csat}`}>{d.csat}</td>
                    <td className="nowrap">{driverLabel(d.driver)}</td>
                    <td className="comment">{d.comment ?? <span className="muted">(no comment)</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {cursor && (
          <p>
            <button type="button" onClick={loadMore} disabled={loading}>
              {loading ? "Loading…" : `Load more (${(total - items.length).toLocaleString()} left)`}
            </button>
          </p>
        )}
      </section>
    </>
  );
}
