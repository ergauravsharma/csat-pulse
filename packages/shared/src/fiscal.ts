/**
 * Fiscal calendar: support teams report by fiscal month and quarter, not
 * calendar ones (v2's reports were all fiscal). The fiscal year starts in a
 * configurable month (FISCAL_YEAR_START_MONTH: 1 = January ... 12 = December)
 * and is named after the calendar year it ENDS in, so with an April start,
 * Apr 2026 – Mar 2027 is FY27.
 *
 * Used by the API (grouping months into quarters) AND the web app (date
 * presets), so both always agree. All dates are UTC.
 */

export interface FiscalPeriod {
  fiscalYear: number; // e.g. 2027
  quarter: 1 | 2 | 3 | 4;
  month: number; // 1-12 within the fiscal year (1 = the start month)
}

/** Which fiscal year, quarter and month a date falls in. */
export function fiscalPeriodOf(date: Date, startMonth: number): FiscalPeriod {
  const calMonth = date.getUTCMonth() + 1; // 1-12
  const calYear = date.getUTCFullYear();
  // Months since the fiscal year began, 0-11: e.g. start April, date August -> 4
  const offset = (calMonth - startMonth + 12) % 12;
  // A January start means FY = calendar year; otherwise months from the start
  // month onwards belong to the NEXT calendar year's FY
  const fiscalYear = startMonth === 1 || calMonth < startMonth ? calYear : calYear + 1;
  return { fiscalYear, quarter: (Math.floor(offset / 3) + 1) as FiscalPeriod["quarter"], month: offset + 1 };
}

/** "FY27 Q2" */
export function quarterLabel(p: Pick<FiscalPeriod, "fiscalYear" | "quarter">): string {
  return `FY${String(p.fiscalYear).slice(-2)} Q${p.quarter}`;
}

/** First day (UTC) of a fiscal quarter */
export function quarterStart(fiscalYear: number, quarter: number, startMonth: number): Date {
  // The fiscal year's first day: startMonth of (fiscalYear - 1), unless the FY starts in January
  const firstYear = startMonth === 1 ? fiscalYear : fiscalYear - 1;
  const monthIndex = startMonth - 1 + (quarter - 1) * 3; // may run past 11: Date.UTC rolls it into the next year
  return new Date(Date.UTC(firstYear, monthIndex, 1));
}

/** The quarter containing `date`, as [start, end) */
export function quarterRange(date: Date, startMonth: number): { start: Date; end: Date; label: string } {
  const p = fiscalPeriodOf(date, startMonth);
  const start = quarterStart(p.fiscalYear, p.quarter, startMonth);
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 1));
  return { start, end, label: quarterLabel(p) };
}

/** The fiscal year containing `date`, as [start, end) */
export function fiscalYearRange(date: Date, startMonth: number): { start: Date; end: Date; label: string } {
  const { fiscalYear } = fiscalPeriodOf(date, startMonth);
  const start = quarterStart(fiscalYear, 1, startMonth);
  const end = new Date(Date.UTC(start.getUTCFullYear() + 1, start.getUTCMonth(), 1));
  return { start, end, label: `FY${String(fiscalYear).slice(-2)}` };
}

/** "2026-11-30" for a Date (UTC) */
export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
