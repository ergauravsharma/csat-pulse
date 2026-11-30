// Public entry point of @csat-pulse/fake-data: what other packages may import
export { createRng, type Rng } from "./rng.js";
export { SITES, type SiteSpec } from "./catalog.js";
export { buildOrg, toVendorRoster, type Agent, type Manager, type Org } from "./org.js";
export {
  createSurveyFactory,
  defaultIncident,
  sampleTimes,
  type GeneratedSurvey,
  type Incident,
  type SurveyFactory,
} from "./surveys.js";
export { generateDataset, summarize, type Dataset, type DatasetOptions } from "./dataset.js";
export { csvEscape, surveysToCsv, CSV_COLUMNS } from "./csv.js";
