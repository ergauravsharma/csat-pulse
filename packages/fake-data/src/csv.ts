/**
 * Survey responses as a CSV file: the format M2's "upload a CSV" feature
 * accepts (v2 had a CSV upload for when the automatic feed missed data).
 */
import { VENDOR_CSV_COLUMNS, type VendorSurvey } from "@csat-pulse/shared";

/** Same columns the API's CSV upload expects (defined once, in @csat-pulse/shared) */
export const CSV_COLUMNS = VENDOR_CSV_COLUMNS;

/**
 * Make one value safe for CSV. Values containing a comma, a quote or a
 * line break must be wrapped in quotes, with inner quotes doubled:
 *   He said "hi", then left  ->  "He said ""hi"", then left"
 */
export function csvEscape(value: string | number | boolean | null): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function surveysToCsv(surveys: VendorSurvey[]): string {
  const header = CSV_COLUMNS.join(",");
  const rows = surveys.map((s) =>
    [
      s.survey_id,
      s.case_id,
      s.responded_at,
      s.channel,
      s.product,
      s.language,
      s.agent_id,
      s.scores.csat, // the nested scores become flat columns
      s.scores.ces,
      s.scores.fcr,
      s.comment,
    ]
      .map(csvEscape)
      .join(","),
  );
  // \r\n line endings: what Excel expects, and fine everywhere else.
  // The "﻿" at the start tells Excel the file is UTF-8 (needed for Japanese text)
  return "﻿" + [header, ...rows].join("\r\n") + "\r\n";
}
