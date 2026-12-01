/**
 * The newest open DSATs this user may see. A Manila manager sees only their
 * team's; the admin sees every site. (The API decides, not this page.)
 * M4 turns this into the full working queue.
 */
import { useEffect, useState } from "react";
import type { DsatListResponse } from "@csat-pulse/shared";
import { fetchDsats } from "./api";
import { timeAgo } from "./IngestionCard";
import { Link, navigate } from "./router";

export function DsatsCard({ showSite }: { showSite: boolean }) {
  const [data, setData] = useState<DsatListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchDsats({ status: "open", limit: 10 }, controller.signal)
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((e) => !controller.signal.aborted && setError((e as Error).message));
    load();
    const timer = setInterval(load, 60_000); // new DSATs arrive with each poll
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  return (
    <section className="card">
      <div className="card-head">
        <h2>Open DSATs{data ? ` · ${data.total.toLocaleString()} in your scope` : ""}</h2>
        <Link to="/dsats">Open the queue →</Link>
      </div>
      {error && <p className="badge badge-down">Couldn't load DSATs: {error}</p>}
      {!data && !error && <p className="badge">Loading…</p>}
      {data && data.items.length === 0 && <p className="muted">No open DSATs. Nice.</p>}
      {data && data.items.length > 0 && (
        <div className="table-wrap">
          <table className="dsat-table clickable">
            <thead>
              <tr>
                <th>When</th>
                {showSite && <th>Site</th>}
                <th>Agent</th>
                <th>Manager</th>
                <th>Product</th>
                <th>CSAT</th>
                <th>Comment</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((d) => (
                <tr key={d.id} onClick={() => navigate(`/dsats/${d.id}`)}>
                  <td className="nowrap" title={new Date(d.respondedAt).toLocaleString()}>
                    {timeAgo(d.respondedAt)}
                  </td>
                  {showSite && <td>{d.siteCode ?? "?"}</td>}
                  <td className="nowrap">{d.agentName ?? d.agentId}</td>
                  <td className="nowrap">{d.managerName ?? "-"}</td>
                  <td className="nowrap">{d.product}</td>
                  <td className={`csat csat-${d.csat}`}>{d.csat}</td>
                  <td className="comment">{d.comment ?? <span className="muted">(no comment)</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
