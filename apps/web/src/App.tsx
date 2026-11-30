/**
 * Home page: API status badge (M0) + data ingestion card (M2).
 * The badge proves the full path works: browser -> Vite proxy -> API -> back.
 * Real pages (DSAT queue, dashboards) arrive in M4 and M5.
 */
import { useEffect, useState } from "react";
import type { HealthResponse } from "@csat-pulse/shared";
import { fetchHealth } from "./api";
import { IngestionCard } from "./IngestionCard";

// The three states the badge can be in, as a "discriminated union":
// TypeScript knows `data` only exists when state is "up", and `message` only when "down"
type ApiStatus =
  | { state: "checking" }
  | { state: "up"; data: HealthResponse }
  | { state: "down"; message: string };

export function App() {
  const [status, setStatus] = useState<ApiStatus>({ state: "checking" });

  useEffect(() => {
    // AbortController cancels the request if the page unmounts first
    const controller = new AbortController();

    fetchHealth(controller.signal)
      .then((data) => setStatus({ state: "up", data }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return; // we cancelled it ourselves: not an error
        setStatus({ state: "down", message: error instanceof Error ? error.message : String(error) });
      });

    return () => controller.abort();
  }, []); // [] = run once, when the page first loads

  return (
    <main className="shell">
      <header>
        <h1>CSAT Pulse</h1>
        <p className="tagline">Survey ingestion, DSAT routing and coaching, dashboards, AI insights.</p>
      </header>

      <section className="card">
        <h2>System status</h2>
        {status.state === "checking" && <p className="badge">Checking API…</p>}
        {status.state === "up" && (
          <p className="badge badge-ok">
            API is up · v{status.data.version} · database {status.data.database} · running for {status.data.uptimeSeconds}s
          </p>
        )}
        {status.state === "down" && (
          <p className="badge badge-down">
            API is down: {status.message}. Is <code>npm run dev</code> running?
          </p>
        )}
      </section>

      <IngestionCard />

      <section className="card">
        <h2>Coming next</h2>
        <ol>
          <li>M3: login + multi-site access</li>
          <li>M4: DSAT workflow</li>
          <li>M5: dashboards + reports</li>
          <li>M6: agent emails + fix library</li>
        </ol>
      </section>
    </main>
  );
}
