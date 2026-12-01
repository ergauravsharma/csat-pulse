/**
 * Reports (M5): how are we doing, where, and why? Everything is limited to
 * your scope by the API (a manager sees their team, the admin every site).
 *
 *   filters      period (fiscal presets), product, channel, site / manager
 *   KPI tiles    CSAT %, DSAT %, effort, FCR, vs the previous period of the same length
 *   trend        CSAT % and DSAT % by week / month / fiscal quarter
 *   drivers      why customers were unhappy (from managers' M4 analysis)
 *   workflow     how the DSAT work is going
 *   breakdowns   by site / manager / agent / product / channel
 *   downloads    CSV of surveys or DSATs, same filters, same scope
 */
import { useEffect, useMemo, useState } from "react";
import {
  DSAT_DRIVERS,
  fiscalYearRange,
  isoDay,
  MIN_SAMPLE,
  quarterRange,
  type Breakdown,
  type BreakdownDimension,
  type Drivers,
  type MeResponse,
  type Metrics,
  type ReportFilters,
  type ReportGrain,
  type ReportMeta,
  type Summary,
  type Trend,
  type WorkflowStats,
} from "@csat-pulse/shared";
import { exportUrl, fetchBreakdown, fetchDrivers, fetchReportMeta, fetchSummary, fetchTrend, fetchWorkflow } from "./api";
import { BarList, LineChart } from "./charts";
import { label, useLang } from "./lang";
import { useCategories } from "./ui";

const DAY = 86_400_000;
type Preset = "last30" | "last90" | "thisQuarter" | "lastQuarter" | "fyToDate" | "all";

/** Turn a preset into from/to days, using the fiscal calendar the API uses */
function rangeFor(preset: Preset, meta: ReportMeta, today = new Date()): { from: string; to: string; label: string } {
  const t = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const fs = meta.fiscalYearStartMonth;
  switch (preset) {
    case "last30":
      return { from: isoDay(new Date(t.getTime() - 29 * DAY)), to: isoDay(t), label: "last 30 days" };
    case "last90":
      return { from: isoDay(new Date(t.getTime() - 89 * DAY)), to: isoDay(t), label: "last 90 days" };
    case "thisQuarter": {
      const q = quarterRange(t, fs);
      return { from: isoDay(q.start), to: isoDay(t), label: `${q.label} so far` };
    }
    case "lastQuarter": {
      const q = quarterRange(new Date(quarterRange(t, fs).start.getTime() - DAY), fs);
      return { from: isoDay(q.start), to: isoDay(new Date(q.end.getTime() - DAY)), label: q.label };
    }
    case "fyToDate": {
      const y = fiscalYearRange(t, fs);
      return { from: isoDay(y.start), to: isoDay(t), label: `${y.label} so far` };
    }
    case "all":
      return { from: meta.firstDay ?? isoDay(t), to: meta.lastDay ?? isoDay(t), label: "all time" };
  }
}

const pct = (v: number | null) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);

export function ReportsPage({ me }: { me: MeResponse }) {
  const role = me.user.role;
  const [meta, setMeta] = useState<ReportMeta | null>(null);
  const [preset, setPreset] = useState<Preset>("last90");
  const [product, setProduct] = useState("");
  const [channel, setChannel] = useState("");
  const [siteCode, setSiteCode] = useState("");
  const [managerId, setManagerId] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchReportMeta().then(setMeta).catch((e) => setError((e as Error).message));
  }, []);

  const range = meta ? rangeFor(preset, meta) : null;
  // One filter object for every card; useMemo keeps it stable so cards only reload when it really changes
  const filters: ReportFilters | null = useMemo(
    () => (range ? { from: range.from, to: range.to, product: product || undefined, channel: (channel || undefined) as ReportFilters["channel"], siteCode: siteCode || undefined, managerId: managerId || undefined } : null),
    [range?.from, range?.to, product, channel, siteCode, managerId],
  );

  if (error) return <p className="badge badge-down">{error}</p>;
  if (!meta || !filters || !range) return <p className="badge">Loading…</p>;

  const managers = meta.managers.filter((m) => !siteCode || m.siteCode === siteCode);
  // Which breakdowns make sense: a manager has no "by site" or "by manager"
  const dims: BreakdownDimension[] =
    role === "admin" ? ["site", "manager", "agent", "product", "channel"] : role === "manager" ? ["agent", "product", "channel"] : ["manager", "agent", "product", "channel"];

  return (
    <>
      <section className="card filters-card">
        <div className="filters">
          <label>
            Period
            <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
              <option value="last30">Last 30 days</option>
              <option value="last90">Last 90 days</option>
              <option value="thisQuarter">This fiscal quarter</option>
              <option value="lastQuarter">Last fiscal quarter</option>
              <option value="fyToDate">Fiscal year to date</option>
              <option value="all">All time</option>
            </select>
          </label>
          <label>
            Product
            <select value={product} onChange={(e) => setProduct(e.target.value)}>
              <option value="">All</option>
              {meta.products.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          <label>
            Channel
            <select value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="">All</option>
              {meta.channels.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          {meta.sites.length > 1 && (
            <label>
              Site
              <select value={siteCode} onChange={(e) => { setSiteCode(e.target.value); setManagerId(""); }}>
                <option value="">All</option>
                {meta.sites.map((s) => (
                  <option key={s.code} value={s.code}>{s.name} ({s.code})</option>
                ))}
              </select>
            </label>
          )}
          {managers.length > 1 && (
            <label>
              Manager
              <select value={managerId} onChange={(e) => setManagerId(e.target.value)}>
                <option value="">All</option>
                {managers.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </label>
          )}
          <span className="muted">
            {range.from} to {range.to} · {me.scopeLabel}
          </span>
        </div>
      </section>

      <KpiTiles filters={filters} periodLabel={range.label} />
      <TrendCard filters={filters} days={(Date.parse(range.to) - Date.parse(range.from)) / DAY + 1} />
      <div className="two-col">
        <DriversCard filters={filters} />
        <WorkflowCard filters={filters} />
      </div>
      <BreakdownCard filters={filters} dims={dims} />

      <section className="card">
        <h2>Download</h2>
        <p className="muted">CSV files open in Excel. They use the filters above and only contain what you can see.</p>
        <div className="button-row">
          <a className="button-link" href={exportUrl("responses", filters)}>Surveys (CSV)</a>
          <a className="button-link secondary" href={exportUrl("dsats", filters)}>DSATs with analysis (CSV)</a>
        </div>
      </section>
    </>
  );
}

/** Load something for the current filters, cancelling the old request when filters change */
function useReport<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[]): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => !controller.signal.aborted && setError((e as Error).message));
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error };
}

// ---------------------------------------------------------------------------

function KpiTiles({ filters, periodLabel }: { filters: ReportFilters; periodLabel: string }) {
  const { data, error } = useReport<Summary>((s) => fetchSummary(filters, s), [filters]);
  if (error) return <p className="badge badge-down">{error}</p>;
  if (!data) return <section className="card"><p className="badge">Loading…</p></section>;
  const c = data.current;
  const p = data.previous;

  return (
    <section className="kpis" aria-label={`Key numbers for the ${periodLabel}`}>
      <Kpi title="Surveys" value={c.responses.toLocaleString()} />
      <Kpi title="CSAT %" value={pct(c.csatPct)} delta={pointsDelta(c.csatPct, p.csatPct, "up")} small={c.responses < MIN_SAMPLE} />
      <Kpi title="DSAT %" value={pct(c.dsatPct)} delta={pointsDelta(c.dsatPct, p.dsatPct, "down")} small={c.responses < MIN_SAMPLE} />
      <Kpi title="Effort (CES, 1-7)" value={c.avgCes === null ? "-" : c.avgCes.toFixed(2)} delta={numberDelta(c.avgCes, p.avgCes, "up")} />
      <Kpi title="First-contact resolution" value={pct(c.fcrPct)} delta={pointsDelta(c.fcrPct, p.fcrPct, "up")} />
      <p className="muted kpi-note">
        {p.responses === 0
          ? "No surveys in the period just before this one, so there is nothing to compare with."
          : `Compared with ${p.from} to ${p.to} (the same number of days just before).`}
      </p>
    </section>
  );
}

type Delta = { text: string; better: boolean | null } | null;

/** Percentage-point change, e.g. "+2.1 pts". `good` says which direction is good. */
function pointsDelta(now: number | null, before: number | null, good: "up" | "down"): Delta {
  if (now === null || before === null) return null;
  const d = (now - before) * 100;
  if (Math.abs(d) < 0.05) return { text: "no change", better: null };
  return { text: `${d > 0 ? "+" : ""}${d.toFixed(1)} pts`, better: good === "up" ? d > 0 : d < 0 };
}
function numberDelta(now: number | null, before: number | null, good: "up" | "down"): Delta {
  if (now === null || before === null) return null;
  const d = now - before;
  if (Math.abs(d) < 0.005) return { text: "no change", better: null };
  return { text: `${d > 0 ? "+" : ""}${d.toFixed(2)}`, better: good === "up" ? d > 0 : d < 0 };
}

function Kpi({ title, value, delta, small }: { title: string; value: string; delta?: Delta; small?: boolean }) {
  return (
    <div className="kpi">
      <div className="kpi-title">{title}</div>
      <div className="kpi-value">{value}</div>
      {delta && (
        // The direction is in words and an arrow, not colour alone
        <div className={`kpi-delta ${delta.better === null ? "" : delta.better ? "delta-good" : "delta-bad"}`}>
          {delta.better === null ? "→" : delta.text.startsWith("+") ? "▲" : "▼"} {delta.text}
          {delta.better !== null && <span className="sr-label"> ({delta.better ? "better" : "worse"})</span>}
        </div>
      )}
      {small && <div className="muted">Small sample</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function TrendCard({ filters, days }: { filters: ReportFilters; days: number }) {
  // Weeks for short ranges, months for long ones; the user can switch
  const [grain, setGrain] = useState<ReportGrain>(days > 180 ? "month" : "week");
  const { data, error } = useReport<Trend>((s) => fetchTrend(filters, grain, s), [filters, grain]);

  return (
    <section className="card">
      <div className="card-head">
        <h2>CSAT % and DSAT % over time</h2>
        <span className="seg">
          {(["week", "month", "quarter"] as const).map((g) => (
            <button key={g} type="button" className={grain === g ? "on" : ""} onClick={() => setGrain(g)}>
              {g === "quarter" ? "Fiscal quarter" : g[0]!.toUpperCase() + g.slice(1)}
            </button>
          ))}
        </span>
      </div>
      {error && <p className="badge badge-down">{error}</p>}
      {data && data.points.length > 0 && (
        <LineChart
          ariaLabel="Line chart of CSAT percentage and DSAT percentage over time"
          labels={data.points.map((p) => p.label)}
          series={[
            { key: "csat", name: "CSAT", colorVar: "--series-1", values: data.points.map((p) => p.csatPct) },
            { key: "dsat", name: "DSAT", colorVar: "--series-2", values: data.points.map((p) => p.dsatPct) },
          ]}
          footnote={(i) => `${data.points[i]!.responses.toLocaleString()} surveys${data.points[i]!.responses < MIN_SAMPLE ? " (small sample)" : ""}`}
        />
      )}
      {data && data.points.length === 0 && <p className="muted">No surveys in this period.</p>}
      {/* Few surveys per point make the lines jump around: say so, and suggest a bigger bucket */}
      {data && grain !== "quarter" && data.points.filter((p) => p.responses < MIN_SAMPLE).length > data.points.length / 2 && (
        <p className="muted">
          Most {grain}s have fewer than {MIN_SAMPLE} surveys, so one or two answers move the line a lot. Try{" "}
          {grain === "week" ? "Month" : "Fiscal quarter"}.
        </p>
      )}
    </section>
  );
}

function DriversCard({ filters }: { filters: ReportFilters }) {
  const { lang } = useLang();
  const categories = useCategories();
  const { data, error } = useReport<Drivers>((s) => fetchDrivers(filters, s), [filters]);
  const nameOf = (code: string) => {
    const c = categories?.find((x) => x.level === 1 && x.code === code);
    return c ? label(c, lang) : code;
  };

  return (
    <section className="card">
      <h2>Why customers were unhappy</h2>
      {error && <p className="badge badge-down">{error}</p>}
      {data && (
        <>
          {data.rows.length > 0 ? (
            <BarList
              ariaLabel="DSATs by driver"
              unit="DSATs"
              bars={data.rows
                .sort((a, b) => b.count - a.count || DSAT_DRIVERS.indexOf(a.driver) - DSAT_DRIVERS.indexOf(b.driver))
                .map((r) => ({
                  key: r.driver,
                  label: nameOf(r.driver),
                  value: r.count,
                  detail: r.controllablePct === null ? undefined : `${Math.round(r.controllablePct * 100)}% agent-controllable`,
                }))}
            />
          ) : (
            <p className="muted">No DSATs analysed in this period yet.</p>
          )}
          <p className="muted">
            {data.categorised.toLocaleString()} analysed · {data.uncategorised.toLocaleString()} not analysed yet (managers pick the driver in the DSAT queue)
          </p>
        </>
      )}
    </section>
  );
}

function WorkflowCard({ filters }: { filters: ReportFilters }) {
  const { data, error } = useReport<WorkflowStats>((s) => fetchWorkflow(filters, s), [filters]);
  return (
    <section className="card">
      <h2>DSAT work</h2>
      {error && <p className="badge badge-down">{error}</p>}
      {data && (
        <>
          <div className="mini-stats">
            <Mini k="Open" v={data.open} />
            <Mini k="In progress" v={data.inProgress} />
            <Mini k="Waiting for QA" v={data.waitingQa} />
            <Mini k="Approved" v={data.approved} />
            <Mini k="Withdrawn" v={data.withdrawn} />
          </div>
          <p className="muted">
            {data.total.toLocaleString()} DSATs in total ·{" "}
            {data.medianHoursToSubmit === null ? "none submitted yet" : `half are submitted within ${formatHours(data.medianHoursToSubmit)}`} ·{" "}
            {data.qaReturnRate === null ? "no QA decisions yet" : `QA sent back ${Math.round(data.qaReturnRate * 100)}% of reviews`}
          </p>
        </>
      )}
    </section>
  );
}

const formatHours = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} days`);

function Mini({ k, v }: { k: string; v: number }) {
  return (
    <div className="stat">
      <div className="stat-value">{v.toLocaleString()}</div>
      <div className="stat-label">{k}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------

const DIM_TITLES: Record<BreakdownDimension, string> = { site: "Site", manager: "Manager", agent: "Agent", product: "Product", channel: "Channel" };

function BreakdownCard({ filters, dims }: { filters: ReportFilters; dims: BreakdownDimension[] }) {
  const [by, setBy] = useState<BreakdownDimension>(dims[0]!);
  const { data, error } = useReport<Breakdown>((s) => fetchBreakdown(filters, by, s), [filters, by]);
  const rows = data?.rows ?? [];

  return (
    <section className="card">
      <div className="card-head">
        <h2>Breakdown</h2>
        <span className="seg">
          {dims.map((d) => (
            <button key={d} type="button" className={by === d ? "on" : ""} onClick={() => setBy(d)}>
              By {DIM_TITLES[d].toLowerCase()}
            </button>
          ))}
        </span>
      </div>
      {error && <p className="badge badge-down">{error}</p>}
      {data && (
        <div className="table-wrap">
          <table className="dsat-table numbers">
            <thead>
              <tr>
                <th>{DIM_TITLES[by]}</th>
                <th>Surveys</th>
                <th>DSATs</th>
                <th>CSAT %</th>
                <th>DSAT %</th>
                <th>Effort</th>
                <th>FCR %</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <BreakdownRow key={r.key} name={r.label} m={r} />
              ))}
            </tbody>
          </table>
          <p className="muted">Sorted by DSATs, most first. † fewer than {MIN_SAMPLE} surveys: treat the percentages with care.</p>
        </div>
      )}
    </section>
  );
}

function BreakdownRow({ name, m }: { name: string; m: Metrics }) {
  const small = m.responses < MIN_SAMPLE;
  return (
    <tr>
      <td className="nowrap">
        {name}
        {small && <span title={`Only ${m.responses} surveys`}> †</span>}
      </td>
      <td>{m.responses.toLocaleString()}</td>
      <td>{m.dsats.toLocaleString()}</td>
      <td>{pct(m.csatPct)}</td>
      <td>{pct(m.dsatPct)}</td>
      <td>{m.avgCes === null ? "-" : m.avgCes.toFixed(2)}</td>
      <td>{pct(m.fcrPct)}</td>
    </tr>
  );
}
