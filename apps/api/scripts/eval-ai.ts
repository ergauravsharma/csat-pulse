/**
 * npm run eval:ai -w apps/api              rules, and Gemini too if GOOGLE_API_KEY is set
 * npm run eval:ai -w apps/api -- --update-baseline   save today's scores as the new baseline
 *
 * Scores category suggestions against the golden set (src/ai/golden.ts) and
 * compares them with eval/baseline.json. Exits with code 1 if a score dropped
 * more than 0.02 below its baseline, so it can gate a change (like Day 29).
 *
 * Gemini cost: 56 comments in batches of 28 = 2 requests per run.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { buildGoldenSet } from "../src/ai/golden.js";
import { GeminiClient } from "../src/ai/llm.js";
import { findRegressions, predictWithModel, predictWithRules, score, type EvalReport } from "../src/ai/eval.js";

const BASELINE = resolve("eval/baseline.json");
const RESULTS = resolve("eval/results");
const update = process.argv.includes("--update-baseline");

const items = buildGoldenSet();
console.log(`Golden set: ${items.length} comments (${items.filter((i) => i.part === "generated").length} generated, ${items.filter((i) => i.part === "realistic").length} realistic)\n`);

const reports: EvalReport[] = [score("rules", items, predictWithRules(items))];

const key = process.env.GOOGLE_API_KEY;
const model = process.env.GEMINI_MODEL || "gemini-3.6-flash";
if (key) {
  console.log(`Asking ${model}...`);
  const client = new GeminiClient({ apiKey: key, model, timeoutMs: Number(process.env.AI_TIMEOUT_SECONDS || 60) * 1000 });
  const { predictions, calls } = await predictWithModel(client, items);
  for (const c of calls) {
    console.log(`  call: ${c.items} comments, ${c.ms} ms, tokens in/out ${c.inputTokens ?? "?"}/${c.outputTokens ?? "?"}${c.error ? `, FAILED: ${c.error}` : ""}`);
  }
  reports.push(score(model, items, predictions));
} else {
  console.log("No GOOGLE_API_KEY: scoring the rules only.");
}

// --- Print ---
console.log("\nsource              overall   generated   realistic   no answer");
for (const r of reports) {
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`.padStart(4);
  console.log(
    `${r.source.padEnd(18)}  ${pct(r.overall.accuracy)}      ${pct(r.parts.generated.accuracy)}        ${pct(r.parts.realistic.accuracy)}        ${r.overall.noAnswer}`,
  );
}
for (const r of reports) {
  if (!r.misses.length) continue;
  console.log(`\n${r.source} misses (true -> predicted):`);
  for (const m of r.misses.slice(0, 25)) console.log(`  [${m.part}] ${m.trueDriver} -> ${m.predicted ?? "none"}: ${m.comment.slice(0, 80)}`);
}

// --- Save + compare ---
mkdirSync(RESULTS, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(resolve(RESULTS, `${stamp}.json`), JSON.stringify(reports, null, 2));

const baseline: Record<string, Record<string, number>> = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {};
// One baseline per source; a Gemini baseline is kept per model name
const baselineKey = (r: EvalReport) => (r.source === "rules" ? "rules" : `gemini:${r.source}`);
const problems = reports.flatMap((r) => findRegressions(r, baseline[baselineKey(r)]));

if (update) {
  for (const r of reports) {
    baseline[baselineKey(r)] = { overall: r.overall.accuracy, generated: r.parts.generated.accuracy, realistic: r.parts.realistic.accuracy };
  }
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`\nBaseline updated: ${BASELINE}`);
} else if (problems.length) {
  console.log("\nREGRESSION:\n  " + problems.join("\n  "));
  process.exit(1);
} else {
  console.log("\nPASS: no score dropped below its baseline.");
}
