/**
 * Writing CSV files that open cleanly in Excel (used by the generator's
 * export and the API's report downloads).
 */

/**
 * Make one value safe for CSV. Values containing a comma, a quote or a
 * line break must be wrapped in quotes, with inner quotes doubled:
 *   He said "hi", then left  ->  "He said ""hi"", then left"
 */
export function csvEscape(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Rows -> CSV text. \r\n line endings are what Excel expects, and the "﻿"
 * at the start tells Excel the file is UTF-8 (needed for Japanese text).
 */
export function toCsv(header: readonly string[], rows: readonly (readonly (string | number | boolean | null | undefined)[])[]): string {
  return "﻿" + [header.map(csvEscape).join(","), ...rows.map((r) => r.map(csvEscape).join(","))].join("\r\n") + "\r\n";
}
