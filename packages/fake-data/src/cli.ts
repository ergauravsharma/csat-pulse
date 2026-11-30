/**
 * Command line: write a fake data set to files.
 *
 *   npm run generate                                   # defaults: 5,000 surveys, 6 months, seed 42
 *   npm run generate -- --surveys 20000 --months 12
 *   npm run generate -- --seed 7 --end 2026-12-01T00:00:00Z
 *
 * Writes to data/generated/ (git-ignored):
 *   roster.json        sites, managers, agents (vendor roster format)
 *   responses.json     every survey (vendor format)
 *   responses.csv      the same surveys as CSV (for M2's CSV upload, or Excel)
 *   ground-truth.json  the hidden true DSAT driver per survey (for the M7 AI eval)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { generateDataset, summarize } from "./dataset.js";
import { surveysToCsv } from "./csv.js";

// Read --flags from the command line (all arrive as strings)
const { values } = parseArgs({
  options: {
    seed: { type: "string", default: "42" },
    surveys: { type: "string", default: "5000" },
    months: { type: "string", default: "6" },
    end: { type: "string" }, // ISO date; default = now
    out: { type: "string", default: "../../data/generated" }, // relative to packages/fake-data
  },
});

const seed = Number(values.seed);
const surveys = Number(values.surveys);
const months = Number(values.months);
const end = values.end ? new Date(values.end) : new Date();

if (!Number.isInteger(seed) || !Number.isInteger(surveys) || !(months > 0) || Number.isNaN(end.getTime())) {
  console.error("Bad arguments. Example: npm run generate -- --seed 42 --surveys 5000 --months 6");
  process.exit(1);
}

const dataset = generateDataset({ seed, surveys, months, end });
const outDir = resolve(values.out);
mkdirSync(outDir, { recursive: true });

const vendorSurveys = dataset.history.map((g) => g.survey);
const groundTruth = dataset.history.map((g) => ({
  survey_id: g.survey.survey_id,
  case_id: g.survey.case_id,
  true_driver: g.truth.driver,
  resubmission: g.truth.resubmission,
}));

writeFileSync(resolve(outDir, "roster.json"), JSON.stringify(dataset.roster, null, 2));
writeFileSync(resolve(outDir, "responses.json"), JSON.stringify(vendorSurveys, null, 2));
writeFileSync(resolve(outDir, "responses.csv"), surveysToCsv(vendorSurveys));
writeFileSync(resolve(outDir, "ground-truth.json"), JSON.stringify(groundTruth, null, 2));

// A short summary so you can see the data makes sense
const s = summarize(dataset.history);
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
console.log(`Generated ${s.total} surveys (seed ${seed}) from ${dataset.start.toISOString().slice(0, 10)} to ${dataset.end.toISOString().slice(0, 10)}`);
console.log(`  Org: ${dataset.org.sites.length} sites, ${dataset.org.managers.length} managers, ${dataset.org.agents.length} agents`);
console.log(`  DSATs: ${s.dsats} (${pct(s.dsatRate)}), with comment: ${pct(s.withComment / Math.max(1, s.total))}, resubmissions: ${s.resubmissions}`);
console.log(`  DSAT drivers: ${Object.entries(s.byDriver).sort((a, b) => b[1] - a[1]).map(([d, n]) => `${d} ${n}`).join(", ")}`);
const inc = dataset.factory.incident;
console.log(`  Built-in outage: ${inc.product}, ${inc.start.toISOString().slice(0, 10)} to ${inc.end.toISOString().slice(0, 10)}`);
console.log(`Files written to ${outDir}`);
