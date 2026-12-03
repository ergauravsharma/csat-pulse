/**
 * The "Suggested category" box on the DSAT page (M7).
 *
 *   Rules: always there, free, made from keywords in the comment
 *   AI:    on request ("Ask AI"), one Gemini call, cached for this DSAT
 *
 * "Use this" fills the category picker; the manager still decides, edits and
 * submits. The suggestion never saves anything by itself.
 */
import { useEffect, useState } from "react";
import type { DsatSuggestions, Suggestion } from "@csat-pulse/shared";
import { askSuggestions, fetchAiStats, fetchSuggestions } from "./api";
import { label, useLang } from "./lang";

export function SuggestionBox({ dsatId, currentCategoryId, onUse }: { dsatId: number; currentCategoryId: number | null; onUse(s: Suggestion): void }) {
  const [data, setData] = useState<DsatSuggestions | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchSuggestions(dsatId, controller.signal)
      .then(setData)
      .catch(() => !controller.signal.aborted && setData(null));
    return () => controller.abort();
  }, [dsatId]);

  async function ask() {
    setAsking(true);
    setNote(null);
    try {
      const result = await askSuggestions({ dsatIds: [dsatId] });
      if (result.fallbackReason) setNote(`AI not used: ${result.fallbackReason}`);
      else if (result.suggested === 0) setNote("The AI had nothing to add for this one.");
      setData(await fetchSuggestions(dsatId));
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setAsking(false);
    }
  }

  if (!data) return null;
  const canAsk = data.aiEnabled && !data.ai;
  return (
    <div className="suggestion-box">
      <div className="suggestion-head">
        <strong>Suggested category</strong>
        {canAsk && (
          <button type="button" className="secondary" onClick={ask} disabled={asking || data.callsLeftToday === 0}>
            {asking ? "Asking…" : "Ask AI"}
          </button>
        )}
        {data.aiEnabled && <span className="muted">{data.callsLeftToday} AI calls left today</span>}
        {!data.aiEnabled && <span className="muted">AI is off (no API key), so only the keyword rules are used.</span>}
      </div>
      {data.ai && <SuggestionLine s={data.ai} current={currentCategoryId} onUse={onUse} />}
      {data.rules && <SuggestionLine s={data.rules} current={currentCategoryId} onUse={onUse} />}
      {note && <p className="muted">{note}</p>}
    </div>
  );
}

function SuggestionLine({ s, current, onUse }: { s: Suggestion; current: number | null; onUse(s: Suggestion): void }) {
  const { lang } = useLang();
  const who = s.source === "gemini" ? "AI" : "Rules";
  if (!s.categoryId) {
    return (
      <p className="suggestion">
        <span className="source-tag">{who}</span> <span className="muted">No suggestion. {s.reason}</span>
      </p>
    );
  }
  const inUse = s.categoryId === current;
  return (
    <p className="suggestion">
      <span className="source-tag">{who}</span> <strong>{s.categoryPath.map((c) => label(c, lang)).join(" › ")}</strong>{" "}
      <span className={`confidence confidence-${s.confidence}`}>{s.confidence} confidence</span>
      <span className="muted"> · {s.reason}</span>{" "}
      {inUse ? (
        <span className="muted">(picked)</span>
      ) : (
        <button type="button" className="link-button" onClick={() => onUse(s)}>
          Use this
        </button>
      )}
    </p>
  );
}

/**
 * On the queue: one button that asks the AI about the next few DSATs on your
 * to-do list in ONE call (AI_BATCH_SIZE, default 10: far cheaper than 10 separate calls).
 */
export function AskAiForQueue() {
  const [state, setState] = useState<{ enabled: boolean; left: number; batch: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchAiStats(controller.signal)
      .then((s) => setState({ enabled: s.usage.enabled, left: Math.max(0, s.usage.dailyLimit - s.usage.callsToday), batch: s.usage.batchSize }))
      .catch(() => !controller.signal.aborted && setState(null));
    return () => controller.abort();
  }, []);

  async function ask() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await askSuggestions({ next: state!.batch });
      setMessage(
        r.fallbackReason
          ? `AI not used: ${r.fallbackReason}`
          : r.suggested
            ? `AI suggestions ready for ${r.suggested} DSAT${r.suggested === 1 ? "" : "s"}. Open one to see it.`
            : "Nothing new to ask about: the oldest DSATs already have AI suggestions.",
      );
      setState((s) => (s ? { ...s, left: Math.max(0, s.left - 1) } : s));
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!state?.enabled) return null;
  return (
    <span className="ask-ai">
      <button type="button" className="secondary" onClick={ask} disabled={busy || state.left === 0} title={`One AI call for up to ${state.batch} DSATs`}>
        {busy ? "Asking…" : `Ask AI about the next ${state.batch}`}
      </button>
      <span className="muted">{state.left} calls left today</span>
      {message && <span className="muted">{message}</span>}
    </span>
  );
}
