/**
 * The app shell: login page when signed out; when signed in, a header
 * (who you are, what you see, navigation, EN/日本語) and the current page.
 *
 *   #/                    Home: status, newest open DSATs, ingestion
 *   #/dsats               DSAT queue (M4)
 *   #/dsats/:id           One DSAT: analysis, QA review, timeline (M4)
 *   #/reports             Reports: KPIs, trends, drivers, breakdowns, CSV (M5)
 *   #/insights            Weekly themes + how good the AI suggestions are (M7)
 *   #/fixes               Fix library: approved coaching, searchable (M6)
 *   #/emails              Coaching emails sent to agents (M6)
 *   #/admin/categories    Category tree (admins, M4)
 */
import { useEffect, useState } from "react";
import { ROLE_LABELS, type HealthResponse, type MeResponse } from "@csat-pulse/shared";
import { fetchHealth } from "./api";
import { AuthProvider, useAuth } from "./auth";
import { CategoriesPage } from "./CategoriesPage";
import { DsatPage } from "./DsatPage";
import { DsatsCard } from "./DsatsCard";
import { IngestionCard } from "./IngestionCard";
import { LangProvider, LangToggle } from "./lang";
import { LoginPage } from "./LoginPage";
import { EmailsPage } from "./EmailsPage";
import { FixLibraryPage } from "./FixLibraryPage";
import { InsightsPage } from "./InsightsPage";
import { QueuePage } from "./QueuePage";
import { ReportsPage } from "./ReportsPage";
import { Link, useRoute } from "./router";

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
  return (
    // Tokyo starts in Japanese (category labels); anyone can switch
    <LangProvider defaultLang={state.me.user.siteCode === "TYO" ? "ja" : "en"}>
      <SignedIn me={state.me} />
    </LangProvider>
  );
}

function SignedIn({ me }: { me: MeResponse }) {
  const { signOut } = useAuth();
  const route = useRoute();
  const isAdmin = me.user.role === "admin";

  let page;
  switch (route.page) {
    case "home":
      page = <Home isAdmin={isAdmin} />;
      break;
    case "queue":
      page = <QueuePage me={me} />;
      break;
    case "dsat":
      page = <DsatPage id={route.id} />;
      break;
    case "reports":
      page = <ReportsPage me={me} />;
      break;
    case "insights":
      page = <InsightsPage me={me} />;
      break;
    case "fixes":
      page = <FixLibraryPage />;
      break;
    case "emails":
      page = <EmailsPage me={me} />;
      break;
    case "categories":
      page = isAdmin ? <CategoriesPage /> : <p className="badge badge-down">Only admins can edit categories.</p>;
      break;
    default:
      page = <p className="badge badge-down">Page not found.</p>;
  }

  return (
    // Reports need room for charts and wide tables
    <main className={route.page === "reports" ? "shell wide" : "shell"}>
      <header className="topbar">
        <div>
          <h1>CSAT Pulse</h1>
          <nav className="nav">
            <Link to="/" className={route.page === "home" ? "on" : ""}>Home</Link>
            <Link to="/dsats" className={route.page === "queue" || route.page === "dsat" ? "on" : ""}>DSAT queue</Link>
            <Link to="/reports" className={route.page === "reports" ? "on" : ""}>Reports</Link>
            <Link to="/insights" className={route.page === "insights" ? "on" : ""}>Insights</Link>
            <Link to="/fixes" className={route.page === "fixes" ? "on" : ""}>Fix library</Link>
            {/* Coaching emails are about named agents: not for viewers */}
            {me.user.role !== "viewer" && (
              <Link to="/emails" className={route.page === "emails" ? "on" : ""}>Emails</Link>
            )}
            {isAdmin && (
              <Link to="/admin/categories" className={route.page === "categories" ? "on" : ""}>Categories</Link>
            )}
          </nav>
        </div>
        <div className="whoami">
          <div className="whoami-name">{me.user.name}</div>
          <div className="muted">
            {ROLE_LABELS[me.user.role]} · {me.scopeLabel}
          </div>
          <LangToggle />
          <button type="button" className="link-button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      {page}
    </main>
  );
}

function Home({ isAdmin }: { isAdmin: boolean }) {
  return (
    <>
      <SystemStatus />
      {/* Admins see every site, so the DSAT table gets a Site column */}
      <DsatsCard showSite={isAdmin} />
      <IngestionCard canRun={isAdmin} />
      <section className="card">
        <h2>Coming next</h2>
        <ol>
          <li>M8: deploy + live demo</li>
        </ol>
      </section>
    </>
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
