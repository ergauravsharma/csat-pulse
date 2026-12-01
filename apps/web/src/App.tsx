/**
 * The app shell: login page when signed out; when signed in, a header
 * saying who you are and what you can see, then the cards.
 *
 *   M0  System status (API + database health)
 *   M2  Data ingestion (admins also get "Run now")
 *   M3  Open DSATs, scoped to your site or team
 * Real pages (DSAT queue, dashboards) arrive in M4 and M5.
 */
import { useEffect, useState } from "react";
import { ROLE_LABELS, type HealthResponse, type MeResponse } from "@csat-pulse/shared";
import { fetchHealth } from "./api";
import { AuthProvider, useAuth } from "./auth";
import { DsatsCard } from "./DsatsCard";
import { IngestionCard } from "./IngestionCard";
import { LoginPage } from "./LoginPage";

export function App() {
  return (
    <AuthProvider>
      <Screen />
    </AuthProvider>
  );
}

/** Picks the screen from the sign-in state */
function Screen() {
  const { state } = useAuth();
  if (state.status === "loading") return <main className="shell"><p className="badge">Loading…</p></main>;
  if (state.status === "signed-out") return <LoginPage />;
  return <Home me={state.me} />;
}

function Home({ me }: { me: MeResponse }) {
  const { signOut } = useAuth();
  const isAdmin = me.user.role === "admin";

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <h1>CSAT Pulse</h1>
          <p className="tagline">Survey ingestion, DSAT routing and coaching, dashboards, AI insights.</p>
        </div>
        <div className="whoami">
          <div className="whoami-name">{me.user.name}</div>
          <div className="muted">
            {ROLE_LABELS[me.user.role]} · {me.scopeLabel}
          </div>
          <button type="button" className="link-button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>

      <SystemStatus />
      {/* Admins see every site, so the DSAT table gets a Site column */}
      <DsatsCard showSite={isAdmin} />
      <IngestionCard canRun={isAdmin} />

      <section className="card">
        <h2>Coming next</h2>
        <ol>
          <li>M4: DSAT workflow (root cause, coaching notes, QA review)</li>
          <li>M5: dashboards + reports</li>
          <li>M6: agent emails + fix library</li>
          <li>M7: AI category suggestions + weekly themes</li>
        </ol>
      </section>
    </main>
  );
}

// The three states the badge can be in, as a "discriminated union":
// TypeScript knows `data` only exists when state is "up", and `message` only when "down"
type ApiStatus =
  | { state: "checking" }
  | { state: "up"; data: HealthResponse }
  | { state: "down"; message: string };

function SystemStatus() {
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
          API is down: {status.message}. Is <code>npm run dev:api</code> running?
        </p>
      )}
    </section>
  );
}
