/**
 * Reading an uploaded survey CSV (the same columns `npm run generate` writes).
 *
 * Every row is checked with the SAME schema the API feed uses, and each bad
 * row is reported with its line number, so a person can fix the file instead
 * of guessing why "the upload failed".
 */
import { VENDOR_CSV_COLUMNS, VendorSurveySchema, type VendorSurvey } from "@csat-pulse/shared";
import { parse } from "csv-parse/sync";

export interface CsvRowError {
  line: number; // line in the file (line 1 = header)
  reason: string;
}

export interface ParsedCsv {
  surveys: VendorSurvey[];
  errors: CsvRowError[];
  rows: number;
}

export class CsvFormatError extends Error {}

/** "true"/"false", "yes"/"no", "1"/"0" -> boolean; anything else stays as-is (and fails validation) */
function toBool(value: string): boolean | string {
  const v = value.trim().toLowerCase();
  if (["true", "yes", "1"].includes(v)) return true;
  if (["false", "no", "0"].includes(v)) return false;
  return value;
}

export function parseSurveyCsv(text: string): ParsedCsv {
  let records: { record: Record<string, string>; info: { lines: number } }[];
  try {
    records = parse(text, {
      bom: true, // ignore Excel's UTF-8 marker at the start of the file
      columns: true, // first line = column names -> each row becomes an object
      skip_empty_lines: true,
      info: true, // tell us which line each row came from
    });
  } catch (error) {
    throw new CsvFormatError(`Not a valid CSV file: ${(error as Error).message}`);
  }

  // Check the header once, before looking at any rows
  const header = records[0] ? Object.keys(records[0].record) : [];
  const missing = VENDOR_CSV_COLUMNS.filter((c) => !header.includes(c));
  if (records.length > 0 && missing.length > 0) {
    throw new CsvFormatError(`Missing column(s): ${missing.join(", ")}. Expected: ${VENDOR_CSV_COLUMNS.join(",")}`);
  }

  const surveys: VendorSurvey[] = [];
  const errors: CsvRowError[] = [];

  for (const { record: r, info } of records) {
    // Flat CSV columns -> the vendor's nested shape, then the shared schema checks it
    const candidate = {
      survey_id: r.survey_id,
      case_id: r.case_id,
      responded_at: r.responded_at,
      channel: r.channel,
      product: r.product,
      language: r.language,
      agent_id: r.agent_id,
      scores: {
        csat: r.csat === "" ? NaN : Number(r.csat),
        ces: r.ces === "" ? NaN : Number(r.ces),
        fcr: toBool(r.fcr ?? ""),
      },
      comment: r.comment ? r.comment : null, // empty cell = no comment
    };
    const checked = VendorSurveySchema.safeParse(candidate);
    if (checked.success) surveys.push(checked.data);
    else errors.push({ line: info.lines, reason: checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  }

  return { surveys, errors, rows: records.length };
}
