/**
 * Insights (M7): weekly themes, and how well the category suggestions work.
 *
 *   Weekly themes   "what were customers unhappy about, and what changed?"
 *                   Counts from the database; words from Gemini (or a template).
 *   Suggestions     how often managers kept the suggested driver / category,
 *                   rules vs AI, plus today's AI usage.
 */
import { useEffect, useState } from "react";
import type { AiStats, MeResponse, ReportMeta, ThemesResponse, Theme } from "@csat-pulse/shared";
import { fetchAiStats, fetchReportMeta, fetchThemes, generateThemes } from "./api";
import { timeAgo } from "./IngestionCard";

const DAY = 86_400_000;

/** The last 8 Mondays (UTC), newest first; the first is the current, unfinished week */
function recentMondays(now = new Date()): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  return Array.from({ length: 8 }, (_, i) => new Date(monday - i * 7 * DAY).toISOString().slice(0, 10));
}

export function InsightsPage({ me }: { me: MeResponse }) {
  // Writing a summary uses an AI call: reload the usage numbers afterwards
  const [statsKey, setStatsKey] = useState(0);
  return (
    <>
      <ThemesCard me={me} onGenerated={() => setStatsKey((k) => k + 1)} />
      <SuggestionStatsCard key={statsKey} isAdmin={me.user.role === "admin"} />
    </>
  );
}

function ThemesCard({ me, onGenerated }: { me: MeResponse; onGenerated(): void }) {
  const weeks = recentMondays();
  const [week, setWeek] = useState(weeks[1]!); // last complete week
  const [siteCode, setSiteCode] = useState("");
  const [meta, setMeta] = useState<ReportMeta | null>(null);
  const [data, setData] = useState<ThemesResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canGenerate = me.user.role !== "viewer";

  useEffect(() => {
    if (me.user.role === "admin") fetchReportMeta().then(setMeta).catch(() => setMeta(null));
  }, [me.user.role]);

  useEffect(() => {
    const controller = new AbortController();
    setNote(null);
    fetchThemes(week, siteCode || null, controller.signal)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => !controller.signal.aborted && setError((e as Error).message));
    return () => controller.abort();
  }, [week, siteCode]);

  async function generate() {
    setBusy(true);
    setNote(null);
    try {
      const d = await generateThemes(week, siteCode || null);
      setData(d);
      onGenerated();
      // With AI switched off the page already says so; only explain unexpected fallbacks (budget, errors)
      if (d.fallbackReason && d.aiEnabled) setNote(`Written by the template instead of AI: ${d.fallbackReason}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const t = data?.themes ?? null;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Weekly themes</h2>
        {canGenerate && (
          <button type="button" onClick={generate} disabled={busy}>
            {busy ? "Writing…" : t ? "Write it again" : "Write this week's summary"}
          </button>
        )}
      </div>
      <div className="filters">
        <label>
          Week (Monday to Sunday)
          <select value={week} onChange={(e) => setWeek(e.target.value)}>
            {weeks.map((w, i) => (
              <option key={w} value={w}>
                {w}
                {i === 0 ? " (this week, so far)" : ""}
              </option>
            ))}
          </select>
        </label>
        {meta && meta.sites.length > 1 && (
          <label>
            Site
            <select value={siteCode} onChange={(e) => setSiteCode(e.target.value)}>
              <option value="">All sites</option>
              {meta.sites.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name} ({s.code})
                </option>
              ))}
            </select>
          </label>
        )}
        {data && !data.aiEnabled && <span className="muted">AI is off: summaries are written by a template from the same numbers.</span>}
      </div>

      {error && <p className="badge badge-down">{error}</p>}
      {note && <p className="notice">{note}</p>}
      {data && !t && <p className="muted">No summary for this week yet.{canGenerate ? " Press the button to write one." : ""}</p>}

      {t && (
        <div className="themes">
          <p className="headline">{t.headline}</p>
          <p className="muted">
            {t.scopeLabel} · {t.weekStart} to {t.weekEnd} · {t.dsats} DSATs ({t.previousDsats} the week before) · {t.analysed} analysed by managers, the rest
            sorted by the keyword rules · written by {t.source === "gemini" ? `AI (${t.model})` : "the template"} {timeAgo(t.generatedAt)}
          </p>
          {t.themes.map((theme) => (
            <ThemeRow key={theme.driver} theme={theme} />
          ))}
          {t.watch.length > 0 && (
            <>
              <h3>Watch next week</h3>
              <ul>
                {t.watch.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** One theme, with OUR counts beside the model's words. More DSATs = worse, said with an arrow and words */
function ThemeRow({ theme }: { theme: Theme }) {
  const diff = theme.count - theme.previousCount;
  return (
    <article className="theme">
      <div className="theme-head">
        <strong>{theme.title}</strong>
        <span className="theme-count">
          {theme.count} DSAT{theme.count === 1 ? "" : "s"}{" "}
          <span className={diff > 0 ? "delta-bad" : diff < 0 ? "delta-good" : "muted"}>
            {diff > 0 ? `▲ ${diff} more than last week` : diff < 0 ? `▼ ${-diff} fewer than last week` : "→ same as last week"}
          </span>
        </span>
      </div>
      <p>{theme.detail}</p>
    </article>
  );
}

function SuggestionStatsCard({ isAdmin }: { isAdmin: boolean }) {
  const [stats, setStats] = useState<AiStats | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchAiStats(controller.signal)
      .then(setStats)
      .catch(() => !controller.signal.aborted && setStats(null));
    return () => controller.abort();
  }, []);
  if (!stats) return null;

  const pct = (n: number, d: number) => (d === 0 ? "-" : `${Math.round((n / d) * 100)}%`);
  const u = stats.usage;
  return (
    <section className="card">
      <h2>Category suggestions: are they any good?</h2>
      <p className="muted">
        Once a manager submits a DSAT, we compare their category with what was suggested. Rules suggestions are made when a DSAT is first opened,
        AI ones when someone asks. The offline evaluation (npm run eval:ai) scores both against a labelled golden set.
      </p>
      <div className="table-wrap">
        <table className="dsat-table numbers">
          <thead>
            <tr>
              <th>Source</th>
              <th>Made</th>
              <th>Submitted since</th>
              <th>Same driver</th>
              <th>Same category</th>
            </tr>
          </thead>
          <tbody>
            {stats.sources.map((s) => (
              <tr key={s.source}>
                <td>{s.source === "gemini" ? "AI" : "Keyword rules"}</td>
                <td>{s.made.toLocaleString()}</td>
                <td>{s.decided.toLocaleString()}</td>
                <td>{pct(s.driverMatches, s.decided)}</td>
                <td>{pct(s.exactMatches, s.decided)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        AI: {u.enabled ? `${u.model}, ${u.callsToday} of ${u.dailyLimit} calls used today (resets at midnight UTC)` : "off (no GOOGLE_API_KEY set)"}
      </p>
      {isAdmin && u.recent.length > 0 && (
        <div className="table-wrap">
          <table className="dsat-table">
            <thead>
              <tr>
                <th>When</th>
                <th>For</th>
                <th>Result</th>
                <th>DSATs</th>
                <th>Time</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {u.recent.map((c, i) => (
                <tr key={i}>
                  <td className="nowrap">{timeAgo(c.createdAt)}</td>
                  <td>{c.purpose}</td>
                  <td>
                    <span className={`pill ${c.status === "ok" ? "pill-green" : "pill-red"}`}>{c.status}</span>
                  </td>
                  <td>{c.items}</td>
                  <td className="nowrap">{(c.latencyMs / 1000).toFixed(1)} s</td>
                  <td className="comment">{c.error ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
