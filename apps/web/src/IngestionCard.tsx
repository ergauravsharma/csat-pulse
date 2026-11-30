/**
 * "Data ingestion" card: is survey data flowing in, and how fresh is it?
 * Refreshes itself every 30 seconds.
 *
 * "Last updated" matters: in v1 the whole point was that managers saw DSAT
 * feedback within ~20 minutes instead of 3 days, so data freshness is the
 * first thing a manager (or an on-call engineer) should be able to see.
 *
 * Totals are scoped by the API (a manager sees their team's counts).
 * Admins also get a "Run now" button (M3: role-based, replacing M2's token).
 */
import { useEffect, useState } from "react";
import type { IngestionRun, IngestionStatus } from "@csat-pulse/shared";
import { fetchIngestionStatus, fetchRecentRuns, runIngestionNow } from "./api";

const REFRESH_MS = 30_000;

/** "just now", "4 min ago", "3 h ago", "2 days ago" */
export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** One line per run, e.g. "poll · +12 new, 1 updated, 2 new DSATs" */
function describeRun(run: IngestionRun): string {
  if (run.status === "running") return `${run.kind} · running…`;
  if (run.status === "failed") return `${run.kind} · failed: ${run.error ?? "unknown error"}`;
  const parts = [`+${run.inserted} new`];
  if (run.updated) parts.push(`${run.updated} updated`);
  if (run.newDsats) parts.push(`${run.newDsats} new DSATs`);
  if (run.retries) parts.push(`${run.retries} retries`);
  return `${run.kind} · ${parts.join(", ")}`;
}

type CardState =
  | { state: "loading" }
  | { state: "ready"; status: IngestionStatus; runs: IngestionRun[] }
  | { state: "error"; message: string };

export function IngestionCard({ canRun = false }: { canRun?: boolean }) {
  const [card, setCard] = useState<CardState>({ state: "loading" });
  const [running, setRunning] = useState(false);
  const [runMessage, setRunMessage] = useState<string | null>(null);
  // Bumping this number makes the effect below load again (after "Run now")
  const [reloadKey, setReloadKey] = useState(0);

  async function runNow() {
    setRunning(true);
    setRunMessage(null);
    try {
      const run = await runIngestionNow();
      setRunMessage(describeRun(run));
    } catch (e) {
      setRunMessage((e as Error).message);
    } finally {
      setRunning(false);
      setReloadKey((k) => k + 1);
    }
  }

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        // Ask for both at the same time instead of one after the other.
        // Run history is admin-only (it holds company-wide counts)
        const [status, runs] = await Promise.all([
          fetchIngestionStatus(controller.signal),
          canRun ? fetchRecentRuns(5, controller.signal) : Promise.resolve([]),
        ]);
        setCard({ state: "ready", status, runs });
      } catch (error) {
        if (!controller.signal.aborted) setCard({ state: "error", message: (error as Error).message });
      }
    }

    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [reloadKey, canRun]);

  return (
    <section className="card">
      <div className="card-head">
        <h2>Data ingestion</h2>
        {canRun && (
          <button type="button" onClick={runNow} disabled={running}>
            {running ? "Running…" : "Run now"}
          </button>
        )}
      </div>
      {runMessage && <p className="muted">Last manual run: {runMessage}</p>}
      {card.state === "loading" && <p className="badge">Loading…</p>}
      {card.state === "error" && <p className="badge badge-down">Couldn't load ingestion status: {card.message}</p>}
      {card.state === "ready" && <IngestionDetails status={card.status} runs={card.runs} />}
    </section>
  );
}

function IngestionDetails({ status, runs }: { status: IngestionStatus; runs: IngestionRun[] }) {
  const failedLast = status.lastRun?.status === "failed";

  return (
    <>
      <p className={`badge ${failedLast ? "badge-down" : status.lastSuccessAt ? "badge-ok" : ""}`}>
        {status.running
          ? "Ingesting now…"
          : status.lastSuccessAt
            ? `Last updated ${timeAgo(status.lastSuccessAt)}`
            : "No successful poll yet: is the mock vendor running?"}
        {status.scheduleMinutes ? ` · polls every ${status.scheduleMinutes} min` : " · automatic polling off"}
      </p>

      <div className="stats">
        <Stat label="Survey cases (your scope)" value={status.totals.responses} />
        <Stat label="DSATs" value={status.totals.dsats} />
        <Stat label="Open DSATs" value={status.totals.openDsats} />
      </div>

      {runs.length > 0 && (
        <>
          <h3>Recent runs</h3>
          <ul className="runs">
            {runs.map((run) => (
              <li key={run.id} className={run.status === "failed" ? "run-failed" : undefined}>
                <span className="run-time">{timeAgo(run.startedAt)}</span> {describeRun(run)}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat">
      {/* toLocaleString adds thousands separators: 5000 -> "5,000" */}
      <div className="stat-value">{value.toLocaleString()}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}
