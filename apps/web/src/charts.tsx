/**
 * Two small SVG charts, built by hand (no chart library), following the
 * project's dataviz rules:
 *   - one y-axis only; recessive hairline gridlines; 2px lines; 8px end dots
 *     with a 2px surface ring; bars at most 24px thick with a 4px rounded end
 *   - a legend for 2+ series, plus direct labels at the line ends
 *   - text in text colours, never the series colour
 *   - a hover layer (crosshair + tooltip) on the line chart, a tooltip per bar
 *   - a table view for every chart (accessibility, and for anyone who wants numbers)
 * Colours come from CSS variables (.viz-root in styles.css), validated for
 * colour-blind separation with the dataviz palette checker.
 */
import { useState, type ReactNode } from "react";

// ---------------------------------------------------------------------------
// Line chart: shares over time (0-100%), e.g. CSAT % and DSAT % per week
// ---------------------------------------------------------------------------

export interface LineSeries {
  key: string;
  name: string;
  colorVar: string; // e.g. "--series-1"
  values: (number | null)[]; // 0..1, null = no data that period (the line breaks)
}

interface LineChartProps {
  labels: string[]; // one per point, e.g. "Week of 3 Nov"
  series: LineSeries[];
  /** Extra lines for the tooltip, e.g. "412 surveys" */
  footnote?: (index: number) => string;
  ariaLabel: string;
}

const W = 760; // drawing units; the SVG scales to the card's width
const H = 260;
const PAD = { top: 16, right: 92, bottom: 30, left: 40 }; // right side holds the end labels

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function LineChart({ labels, series, footnote, ariaLabel }: LineChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const n = labels.length;
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const y = (v: number) => PAD.top + (1 - v) * innerH;

  /** "M x y L x y ..." with a fresh "M" after each gap, so missing periods aren't bridged */
  function pathOf(values: (number | null)[]): string {
    let d = "";
    let pen = false;
    values.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  }

  /** Nearest point to the mouse, from its position across the chart */
  function onMove(e: React.MouseEvent<SVGRectElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const fraction = (e.clientX - box.left) / box.width;
    setHover(Math.max(0, Math.min(n - 1, Math.round(fraction * (n - 1)))));
  }

  // Show about 6 x-axis labels however many points there are
  const every = Math.max(1, Math.ceil(n / 6));

  return (
    <div className="viz-root">
      <div className="chart-top">
        <Legend items={series.map((s) => ({ name: s.name, colorVar: s.colorVar }))} />
        <button type="button" className="link-button" onClick={() => setShowTable((t) => !t)}>
          {showTable ? "Show chart" : "Show as table"}
        </button>
      </div>

      {showTable ? (
        <DataTable
          head={["Period", ...series.map((s) => s.name), ...(footnote ? ["Surveys"] : [])]}
          rows={labels.map((l, i) => [l, ...series.map((s) => (s.values[i] === null ? "-" : pct(s.values[i]!))), ...(footnote ? [footnote(i)] : [])])}
        />
      ) : (
        <div className="chart-box">
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel} className="chart-svg">
            {/* Recessive gridlines + y labels at 0, 25, 50, 75, 100% */}
            {[0, 0.25, 0.5, 0.75, 1].map((g) => (
              <g key={g}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(g)} y2={y(g)} className={g === 0 ? "axis" : "grid"} />
                <text x={PAD.left - 8} y={y(g) + 4} className="tick" textAnchor="end">
                  {pct(g)}
                </text>
              </g>
            ))}
            {labels.map((l, i) =>
              i % every === 0 ? (
                <text key={l} x={x(i)} y={H - 8} className="tick" textAnchor="middle">
                  {l.replace("Week of ", "")}
                </text>
              ) : null,
            )}

            {series.map((s) => {
              // The last point that has data gets the end dot and the direct label
              const last = s.values.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0).pop();
              return (
                <g key={s.key}>
                  <path d={pathOf(s.values)} fill="none" stroke={`var(${s.colorVar})`} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  {last !== undefined && (
                    <>
                      <circle cx={x(last)} cy={y(s.values[last]!)} r={4} fill={`var(${s.colorVar})`} stroke="var(--surface-1)" strokeWidth={2} />
                      <text x={x(last) + 10} y={y(s.values[last]!) + 4} className="end-label">
                        {s.name} {pct(s.values[last]!)}
                      </text>
                    </>
                  )}
                </g>
              );
            })}

            {/* Crosshair + highlighted points while hovering */}
            {hover !== null && (
              <g>
                <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={H - PAD.bottom} className="crosshair" />
                {series.map((s) =>
                  s.values[hover] === null ? null : (
                    <circle key={s.key} cx={x(hover)} cy={y(s.values[hover]!)} r={4} fill={`var(${s.colorVar})`} stroke="var(--surface-1)" strokeWidth={2} />
                  ),
                )}
              </g>
            )}
            {/* An invisible layer that catches the mouse over the whole plot (bigger than the lines) */}
            <rect
              x={PAD.left}
              y={PAD.top}
              width={innerW}
              height={innerH}
              fill="transparent"
              onMouseMove={onMove}
              onMouseLeave={() => setHover(null)}
            />
          </svg>

          {hover !== null && (
            <Tooltip leftPct={(x(hover) / W) * 100}>
              <strong>{labels[hover]}</strong>
              {series.map((s) => (
                <div key={s.key}>
                  <Swatch colorVar={s.colorVar} /> {s.name}: {s.values[hover] === null ? "no data" : pct(s.values[hover]!)}
                </div>
              ))}
              {footnote && <div className="muted">{footnote(hover)}</div>}
            </Tooltip>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Horizontal bars: counts per category, e.g. DSATs per driver
// ---------------------------------------------------------------------------

export interface Bar {
  key: string;
  label: string;
  value: number;
  detail?: string; // extra tooltip text
}

export function BarList({ bars, unit, ariaLabel }: { bars: Bar[]; unit: string; ariaLabel: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);
  const max = Math.max(1, ...bars.map((b) => b.value));

  return (
    <div className="viz-root">
      <div className="chart-top">
        <span />
        <button type="button" className="link-button" onClick={() => setShowTable((t) => !t)}>
          {showTable ? "Show chart" : "Show as table"}
        </button>
      </div>
      {showTable ? (
        <DataTable head={["", unit, ""]} rows={bars.map((b) => [b.label, b.value.toLocaleString(), b.detail ?? ""])} />
      ) : (
        <ul className="bars" aria-label={ariaLabel}>
          {bars.map((b) => (
            <li key={b.key} onMouseEnter={() => setHover(b.key)} onMouseLeave={() => setHover(null)} title={`${b.label}: ${b.value} ${unit}${b.detail ? ` · ${b.detail}` : ""}`}>
              <span className="bar-label">{b.label}</span>
              <span className="bar-track">
                {/* Width is the share of the biggest bar (56px kept free for the number), the value sits just past its end */}
                <span className={`bar-fill ${hover === b.key ? "bar-hover" : ""}`} style={{ width: `calc((100% - 56px) * ${b.value / max})` }} />
                <span className="bar-value">{b.value.toLocaleString()}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function Legend({ items }: { items: { name: string; colorVar: string }[] }) {
  return (
    <span className="legend">
      {items.map((i) => (
        <span key={i.name}>
          <Swatch colorVar={i.colorVar} /> {i.name}
        </span>
      ))}
    </span>
  );
}

function Swatch({ colorVar }: { colorVar: string }) {
  return <span className="swatch" style={{ background: `var(${colorVar})` }} aria-hidden="true" />;
}

function Tooltip({ leftPct, children }: { leftPct: number; children: ReactNode }) {
  // Keep the box inside the chart: flip to the left of the crosshair past the middle
  const style = leftPct > 60 ? { right: `${100 - leftPct + 1}%` } : { left: `${leftPct + 1}%` };
  return (
    <div className="chart-tooltip" style={style} role="status">
      {children}
    </div>
  );
}

export function DataTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="table-wrap">
      <table className="dsat-table">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
