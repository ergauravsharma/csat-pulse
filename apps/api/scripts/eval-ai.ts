/**
 * npm run eval:ai -w apps/api                       rules, and Gemini too if GOOGLE_API_KEY is set
 * npm run eval:ai -w apps/api -- --thinking=low     try a thinking level (minimal|low|medium|high)
 * npm run eval:ai -w apps/api -- --batch=5 --timeout=120   comments per request / seconds to wait
 * npm run eval:ai -w apps/api -- --model=<name>     try another Gemini model (e.g. when one is overloaded)
 *
 * After 2 "busy"/"quota" refusals in a row the run stops asking (the rest would fail too).
 * npm run eval:ai -w apps/api -- --update-baseline  save today's scores as the new baseline
 *
 * Scores category suggestions against the golden set (src/ai/golden.ts) and
 * compares them with eval/baseline.json. Exits with code 1 if a score dropped
 * more than 0.02 below its baseline, so it can gate a change (like Day 29).
 *
 * Gemini cost: 56 comments in batches of AI_BATCH_SIZE (default 10) = 6 requests per run.
 * A run where a request failed is INCOMPLETE: it's shown, but never gated or saved as a baseline.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { buildGoldenSet } from "../src/ai/golden.js";
import { GeminiClient, THINKING_LEVELS, type ThinkingSetting } from "../src/ai/llm.js";
import { findRegressions, predictWithModel, predictWithRules, score, type EvalReport } from "../src/ai/eval.js";

const BASELINE = resolve("eval/baseline.json");
const RESULTS = resolve("eval/results");
const update = process.argv.includes("--update-baseline");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const thinking = (arg("thinking") ?? process.env.AI_THINKING_LEVEL ?? "") || undefined;
const batch = Number(arg("batch") ?? process.env.AI_BATCH_SIZE ?? 10);
const timeoutSeconds = Number(arg("timeout") ?? process.env.AI_TIMEOUT_SECONDS ?? 60);
if (!Number.isInteger(batch) || batch < 1 || batch > 56 || !(timeoutSeconds > 0)) {
  console.error("--batch must be 1-56 and --timeout a number of seconds");
  process.exit(2);
}
if (thinking && !THINKING_LEVELS.includes(thinking as ThinkingSetting)) {
  console.error(`--thinking must be one of: ${THINKING_LEVELS.join(", ")}`);
  process.exit(2);
}

const items = buildGoldenSet();
console.log(`Golden set: ${items.length} comments (${items.filter((i) => i.part === "generated").length} generated, ${items.filter((i) => i.part === "realistic").length} realistic)\n`);

const reports: EvalReport[] = [score("rules", items, predictWithRules(items))];
const incomplete = new Set<string>(); // sources with a failed request

const key = process.env.GOOGLE_API_KEY;
const model = arg("model") || process.env.GEMINI_MODEL || "gemini-3.6-flash";
if (key) {
  const source = thinking ? `${model} (thinking ${thinking})` : model;
  console.log(`Asking ${source}: ${batch} comments per request, ${timeoutSeconds} s time limit...`);
  const client = new GeminiClient({ apiKey: key, model, timeoutMs: timeoutSeconds * 1000, thinking: thinking as ThinkingSetting | undefined });
  const { predictions, calls } = await predictWithModel(client, items, batch);
  for (const c of calls) {
    const perComment = (c.ms / c.items / 1000).toFixed(1);
    console.log(
      `  call: ${c.items} comments, ${(c.ms / 1000).toFixed(1)} s (${perComment} s per comment), tokens in/thinking/out ${c.inputTokens ?? "?"}/${c.thinkingTokens ?? "?"}/${c.outputTokens ?? "?"}${c.error ? `\n    FAILED: ${c.error.slice(0, 160)}` : ""}`,
    );
  }
  if (calls.some((c) => c.error)) incomplete.add(source);
  reports.push(score(source, items, predictions));
} else {
  console.log("No GOOGLE_API_KEY: scoring the rules only.");
}

// --- Print ---
const pct = (x: number | null) => (x === null ? "  -" : `${(x * 100).toFixed(0)}%`).padStart(4);
const width = Math.max(18, ...reports.map((r) => r.source.length));
console.log(`\n${"source".padEnd(width)}  overall  generated  realistic  no answer  right when it answered`);
for (const r of reports) {
  console.log(
    `${r.source.padEnd(width)}  ${pct(r.overall.accuracy)}     ${pct(r.parts.generated.accuracy)}       ${pct(r.parts.realistic.accuracy)}       ${String(r.overall.noAnswer).padStart(3)}        ${pct(r.overall.answeredAccuracy)}`,
  );
}
for (const s of incomplete) console.log(`\nINCOMPLETE: a request for ${s} failed, so its "no answer" items weren't really asked. Not gated, not saved as a baseline.`);
for (const r of reports) {
  if (!r.misses.length) continue;
  // Wrong answers first (they're the interesting ones), then "no answer"
  const wrong = r.misses.filter((m) => m.predicted);
  const none = r.misses.filter((m) => !m.predicted);
  console.log(`\n${r.source}: ${wrong.length} wrong, ${none.length} no answer`);
  for (const m of [...wrong, ...none].slice(0, 25)) console.log(`  [${m.part}] ${m.trueDriver} -> ${m.predicted ?? "none"}: ${m.comment.slice(0, 80)}`);
}

// --- Save + compare ---
mkdirSync(RESULTS, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(resolve(RESULTS, `${stamp}.json`), JSON.stringify(reports, null, 2));

const baseline: Record<string, Record<string, number>> = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
// One baseline per source; a Gemini baseline is kept per model name
const baselineKey = (r: EvalReport) => (r.source === "rules" ? "rules" : `gemini:${r.source}`);
const complete = reports.filter((r) => !incomplete.has(r.source));
const problems = complete.flatMap((r) => findRegressions(r, baseline[baselineKey(r)]));

if (update) {
  for (const r of complete) {
    baseline[baselineKey(r)] = { overall: r.overall.accuracy, generated: r.parts.generated.accuracy, realistic: r.parts.realistic.accuracy };
  }
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`\nBaseline updated: ${BASELINE}`);
} else if (problems.length) {
  console.log("\nREGRESSION:\n  " + problems.join("\n  "));
  process.exit(1);
} else {
  console.log(`\nPASS: no score dropped below its baseline${incomplete.size ? ` (checked: ${complete.map((r) => r.source).join(", ")}; the incomplete run was skipped)` : ""}.`);
}
