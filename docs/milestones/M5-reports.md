# M5: Reports, fiscal calendar and exports

**Goal:** answer the three questions every support leader asks on Monday morning, for exactly the people they're allowed to see:

1. **How are we doing?** CSAT %, DSAT %, effort and first-contact resolution, against the period before.
2. **Where?** By site, manager, agent, product and channel, over weeks, months and *fiscal* quarters.
3. **Why?** Which drivers the managers found when they analysed the DSATs (M4), and how that work is going.

…and let them take the numbers to Excel.

v1 and v2 did this with pages that pulled every survey into Node and counted them in loops, and with calendar quarters only (the business reported in fiscal quarters, so people re-did the numbers by hand). v3 counts in the database, knows the fiscal calendar, and applies the M3 access rules to every number and every CSV row.

```mermaid
flowchart LR
    F[Filters: period, product, channel, site, manager] --> S[Scope from M3: who can see what]
    S --> Q[SQL: GROUP BY, returns additive parts only]
    Q --> M[toMetrics: rates at the very end]
    M --> P[Reports page: tiles, trend, drivers, workflow, breakdown]
    S --> X[CSV export: same filters, same scope]
```

---

## Metric definitions

One definition, used everywhere (API, page, tests):

| Metric | Formula | Notes |
|---|---|---|
| Surveys | count of survey responses | latest answer per survey (re-submissions replace, M2) |
| CSAT % | surveys with score 4-5 ÷ surveys | the usual "top-two box" |
| DSAT % | surveys with score 1-2 ÷ surveys | a 3 is neither |
| Effort (CES) | sum of CES ÷ surveys | 1-7, higher = easier |
| FCR % | surveys marked resolved first time ÷ surveys | |

No surveys gives `null` (shown as "-"), never a misleading 0%. Under 20 surveys (`MIN_SAMPLE`) the page marks the number "small sample" (tiles, trend tooltip, a † in tables), and the trend card suggests a bigger bucket when most points are small.

## The key design idea: additive parts (`reports/queries.ts`)

Every query returns five **counts and sums** per group: `n`, `good`, `dsat`, `cesSum`, `fcr`. Percentages are worked out last, in `toMetrics`.

Why: you can **add counts, but you can't average averages**. A fiscal quarter is three months added together. If one month had 1,000 surveys at 80% and another had 10 at 0%, the quarter is (800 + 0) ÷ 1,010 = 79.2%, not (80% + 0%) ÷ 2 = 40%. Keeping parts additive makes roll-ups exact. The tests check this: the sum of weekly `n` equals the total, and quarter numbers equal a brute-force count in JavaScript.

The SQL uses `count(*) FILTER (WHERE …)` to get all five numbers in one pass over the rows:

```sql
select site_id,
       count(*)                                  as n,
       count(*) filter (where csat >= 4)         as good,
       count(*) filter (where csat <= 2)         as dsat,
       coalesce(sum(ces), 0)                     as ces_sum,
       count(*) filter (where fcr)               as fcr
from survey_responses
where <scope> and responded_at >= $from and responded_at < $to_exclusive and <filters>
group by site_id
```

The **scope condition goes first** and comes from the same `responsesInScope` used in M3, so a manager's report can never include another team. Unknown or out-of-scope filter values simply return nothing; they can't widen what you see.

## Fiscal calendar (`packages/shared/src/fiscal.ts`)

- `FISCAL_YEAR_START_MONTH` (default **4**, April, as many companies use). Fiscal years are named by the year they **end** in: April 2026 to March 2027 is **FY27**.
- `fiscalPeriodOf(date)` gives fiscal year, quarter and month. `quarterRange` / `fiscalYearRange` give exact start/end dates. Shared by the API and the page, so "This fiscal quarter" in the filter and "FY27 Q3" on the chart can't disagree.
- Tests cover April, January (fiscal = calendar) and December starts, and the exact quarter and year boundaries.

## Time buckets

- **Week / month:** `date_trunc('week' | 'month', responded_at at time zone 'UTC')`. Weeks start on Monday (ISO). Gaps are filled with empty points so the x-axis is honest: a week with no surveys is a gap in the line, not a hidden jump.
- **Fiscal quarter:** months from the database, added up in JavaScript into fiscal quarters (exact, thanks to additive parts).
- Everything is in UTC for now; per-site time zones are on the list for later.

## API added (all need a login; all scoped)

| Endpoint | Returns |
|---|---|
| `GET /api/reports/meta` | fiscal start month, first/last day with data, and the products, channels, sites and managers **you** can pick |
| `GET /api/reports/summary` | metrics for the period + the same number of days just before |
| `GET /api/reports/trend?grain=week\|month\|quarter` | one point per bucket, gaps filled |
| `GET /api/reports/breakdown?by=site\|manager\|agent\|product\|channel` | one row per group, most DSATs first |
| `GET /api/reports/drivers` | DSATs per driver (from the M4 analysis), % agent-controllable, how many not analysed yet |
| `GET /api/reports/workflow` | DSATs by status, median hours to submit (`percentile_cont(0.5)`), QA send-back rate |
| `GET /api/reports/export.csv?type=responses\|dsats` | a download, same filters and scope |

Shared query string: `from`, `to` (YYYY-MM-DD, both days included; default the last 90 days; max 3 years), `product`, `channel`, `siteCode`, `managerId`. Bad values get a `400` with a clear message.

## CSV exports (`packages/shared/src/csv.ts`)

- Starts with a **BOM** and uses `\r\n` line ends, so Excel opens it with the right encoding (Japanese text included) instead of garbling it.
- Values with commas, quotes or line breaks are quoted properly.
- The file name says what's inside: `csat-pulse-dsats_2026-09-03_to_2026-12-01.csv`.
- The DSAT export includes the analysis: status, QA status, driver, the full category path (e.g. `Billing > Charged twice`), controllable, root cause, coaching note, who submitted / reviewed and when.
- Same scope as the screen. A manager's file holds their team only; tested.

## Performance: one new index, measured honestly

I ran `EXPLAIN ANALYZE` on 50,000 surveys (about 8 MB):

| Query | Plan | Time |
|---|---|---|
| Manager, 3 months | index scan on `responded_at` | 1.8 ms |
| Admin, group by site | | 3.1 ms |
| Weekly trend for one site | index on (`site_id`, `responded_at`) | 3.7 ms |
| Manager, full year, **before** the new index | seq scan | 5.7 ms |
| Manager, full year, **after** `survey_responses_manager_time_idx` (`manager_id`, `responded_at`) | index scan | 3.1 ms |

At this size the gain is small; the table fits in memory and a sequential scan is cheap. The index is there because the most common report (a manager looking at their own team) reads a small slice of a big table, and that gap grows with the data. Migration: `drizzle/0003_report_indexes.sql`.

## Web: the Reports page (`ReportsPage.tsx`, `charts.tsx`)

- **Filter bar:** Last 30 / 90 days, This / Last fiscal quarter, Fiscal year to date, All time; product; channel; site (admin only) and manager (when you can see more than one). Your scope is shown next to the dates.
- **KPI tiles** with the change against the period before: an arrow **and** the words ("+2.8 pts", plus "better"/"worse" for screen readers). Green/red is extra, never the only signal. DSAT going down shows as better.
- **Trend:** CSAT % and DSAT % lines, one y-axis (0-100%), a legend, direct labels at the line ends, a crosshair tooltip with the survey count, and **Show as table**.
- **Drivers:** horizontal bars, labelled in English or Japanese with the M4 category names.
- **DSAT work:** open / in progress / waiting for QA / approved / withdrawn, median time to submit, QA send-back rate.
- **Breakdown** tabs (only those that make sense for your role: a manager has no "by site"), numbers right-aligned.
- **Downloads** for both CSVs.

Charts are plain SVG and React, no chart library: about 250 lines, so every pixel is explainable. Colours follow a validated palette: blue `#257de0` for CSAT, orange `#f47230` for DSAT. The orange has low contrast on white (under 3:1), so it is never the only way to read the data: the line has a direct label, and every chart has a table view. The app is light-only for now, so no dark-mode palette yet.

## Try it

1. Sign in as **admin@demo.example** → **Reports**. Last 90 days, all sites. Compare the tiles with the period before.
2. Switch the trend to **Fiscal quarter**: labels like `FY27 Q3`.
3. **Product = CloudVault**, period **All time**: the outage shows as a DSAT spike.
4. **Breakdown → By site**, then **By manager**: most DSATs first.
5. Analyse a few DSATs in the **DSAT queue** (M4), come back: **Why customers were unhappy** fills in.
6. **Download** both CSVs and open them in Excel.
7. Sign out → a **manager** (e.g. kasia.torres@bluepeak.example): only your team, no Site filter, no "by site" tab, and the CSV has your team only.

## Tests: 86 API tests (19 new), on PGlite and Postgres

- **Fiscal calendar:** April, January and December starts, year names, quarter and year boundaries.
- **Summary = brute force:** the API's numbers equal a plain JavaScript count over the same surveys, for the admin and for a manager (scoped); the previous period is the right length; empty periods give `null`; bad dates give `400`.
- **Trend:** weeks start on Monday, no gaps, weekly counts add up to the total; quarter labels `FY27 Q1/Q2/Q3` and exact sums.
- **The planted pattern:** the CloudVault outage week has more than twice the median DSAT rate (the fake data from M1 is built to be found).
- **Breakdowns, drivers, workflow** match the database; `meta` only lists what you can see.
- **Exports:** a download with one line per survey, manager scope, the DSAT analysis with a readable category path; `401` when signed out.

Plus a browser run as admin and as a manager (hover, filters, scoping), with no console errors.

## Interview talking points

- "Aggregation runs in SQL and returns additive parts (counts and sums). Rates are computed last, so rolling weeks into fiscal quarters is exact. You can add counts, but you can't average averages."
- "The scope filter from the access-control layer is the first condition in every report query and every CSV, and tests compare the scoped numbers with a brute-force count."
- "Fiscal calendar logic lives in one shared module used by the API and the UI, so the filter and the chart labels can't disagree."
- "I added an index for the manager query and measured it with EXPLAIN ANALYZE. At 50k rows the gain is small (5.7 → 3.1 ms), and I can say why it still matters as data grows."
- "Charts follow accessibility rules: one y-axis, never colour alone (arrows, words, direct labels), a table view for every chart, small-sample warnings."
