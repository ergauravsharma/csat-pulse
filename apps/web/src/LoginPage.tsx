/**
 * Sign-in page. When demo logins are on, it lists them grouped by site:
 * click one to sign in as that person and see what their role can see.
 */
import { useEffect, useState, type FormEvent } from "react";
import { ROLE_LABELS, type DemoAccounts } from "@csat-pulse/shared";
import { fetchDemoAccounts } from "./api";
import { useAuth } from "./auth";

export function LoginPage() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<DemoAccounts | null>(null);

  useEffect(() => {
    fetchDemoAccounts().then(setDemo);
  }, []);

  async function submit(emailToUse: string, passwordToUse: string) {
    setBusy(true);
    setError(null);
    try {
      await signIn(emailToUse, passwordToUse);
    } catch (e) {
      setError((e as Error).message); // e.g. "Invalid email or password"
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault(); // stop the browser's own form submit (page reload)
    submit(email, password);
  }

  // Group demo accounts: "All sites" first, then one group per site
  const groups = new Map<string, DemoAccounts["accounts"]>();
  for (const account of demo?.accounts ?? []) {
    const key = account.siteCode ?? "All sites";
    groups.set(key, [...(groups.get(key) ?? []), account]);
  }

  return (
    <main className="shell">
      <header>
        <h1>CSAT Pulse</h1>
        <p className="tagline">Sign in to see the DSATs and numbers for your site or team.</p>
      </header>

      <section className="card">
        <h2>Sign in</h2>
        <form className="login-form" onSubmit={onSubmit}>
          <label>
            Email
            <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label>
            Password
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && <p className="badge badge-down">{error}</p>}
          <button type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </section>

      {demo && demo.accounts.length > 0 && (
        <section className="card">
          <h2>Demo accounts</h2>
          <p className="muted">
            All use the password <code>{demo.password}</code>. Click one to sign in as that person.
          </p>
          {[...groups.entries()].map(([site, accounts]) => (
            <div key={site} className="demo-group">
              <h3>{site}</h3>
              <div className="demo-list">
                {accounts.map((a) => (
                  <button key={a.email} type="button" className="demo-account" disabled={busy} onClick={() => submit(a.email, demo.password)}>
                    <span className="demo-role">{ROLE_LABELS[a.role]}</span>
                    <span className="demo-name">{a.role === "manager" ? a.name : a.email}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
