/**
 * Starts the mock vendor: build the fake history, catch the live feed up to
 * now, then keep adding surveys while it runs.
 *
 *   npm run dev -w apps/mock-vendor     (or `npm run dev:vendor` from the root)
 */
import { generateDataset } from "@csat-pulse/fake-data";
import { createVendorApp } from "./app.js";
import { loadVendorConfig } from "./config.js";
import { LiveFeed } from "./live-feed.js";
import { ResponseStore } from "./store.js";

const config = loadVendorConfig();

// 1. The history: N surveys over the last M months, ending at historyEnd
const dataset = generateDataset({
  seed: config.VENDOR_SEED,
  surveys: config.VENDOR_HISTORY_SURVEYS,
  months: config.VENDOR_HISTORY_MONTHS,
  end: config.historyEnd,
});
const store = new ResponseStore(dataset.history.map((g) => g.survey));

// 2. Surveys that "arrived" between historyEnd and now (same result after every restart)
const feed = new LiveFeed(dataset.factory, store, config.historyEnd, config.VENDOR_NEW_SURVEY_EVERY_SECONDS, config.VENDOR_SEED);
const caughtUp = feed.advanceTo(new Date());

// 3. Keep the live feed going: check every 5 seconds for surveys that are due
if (config.VENDOR_NEW_SURVEY_EVERY_SECONDS > 0) {
  setInterval(() => {
    const added = feed.advanceTo(new Date());
    if (added > 0) console.log(`+${added} new survey(s), ${store.size} total`);
  }, 5000).unref(); // unref: this timer alone doesn't keep the process alive
}

const app = createVendorApp({
  store,
  roster: dataset.roster,
  factory: dataset.factory,
  apiKey: config.VENDOR_API_KEY,
  failureRate: config.VENDOR_FAILURE_RATE,
});

const server = app.listen(config.VENDOR_PORT, () => {
  console.log(`Mock survey vendor on http://localhost:${config.VENDOR_PORT}`);
  console.log(`  ${dataset.history.length} history surveys + ${caughtUp} live so far (seed ${config.VENDOR_SEED})`);
  if (config.VENDOR_FAILURE_RATE > 0) console.log(`  Simulating failures: ${config.VENDOR_FAILURE_RATE * 100}% of calls return 503`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
