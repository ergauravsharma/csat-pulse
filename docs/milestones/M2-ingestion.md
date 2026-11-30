# M2: Ingestion: getting survey data in, safely

**Goal:** pull surveys from the vendor into our own database every few minutes, with **no duplicates, nothing lost, and every run logged**, even when the vendor is slow, flaky, sends data late, or the same customer re-submits.

This was the heart of v1 (a vendor API polled every 20 minutes) and v2 (Databricks every 3 hours). In v2 the de-duplication was a separate cleanup step. In v3 the **database itself guarantees it**.

```mermaid
flowchart LR
    T[Scheduler<br/>every 5 min] --> S[IngestionService.runPoll]
    S -->|1. GET /v1/roster| V[Mock vendor :4010]
    S -->|2. GET /v1/responses<br/>since watermark − 60 min<br/>follow cursors| V
    S -->|3. per page, one transaction:<br/>UPSERT on case_id + DSATs| DB[(Postgres / PGlite)]
    S -->|4. log counts| R[ingestion_runs]
    W[Web: Data ingestion card] -->|GET /api/ingestion/status| API[API]
    API --> DB
```

---

## Two choices that differ from the original plan

**1. PGlite for local development, not Docker.** Docker Desktop needs 2–4 GB of RAM, which a 7.9 GB laptop can't spare. PGlite is the real Postgres engine compiled to WebAssembly. It runs inside the API process, saves to `data/pglite/`, and uses about 100 MB. Set `DATABASE_URL` and the same code uses a normal Postgres server instead (CI, production, Docker, Neon). CI runs every API test **on both**.

**2. Drizzle ORM, not Prisma.** Drizzle supports PGlite and node-postgres with one schema, writes SQL you can read, and supports `INSERT … ON CONFLICT … DO UPDATE … WHERE` directly, which is the core of this milestone.

---

## The database (`apps/api/src/db/schema.ts`)

| Table | One row per | Notes |
|---|---|---|
| `sites`, `managers`, `agents` | roster entry | Refreshed from `/v1/roster` on every poll |
| `survey_responses` | **support case** (`case_id` is the primary key) | Keeps a snapshot of the agent's site and manager at the time of the survey, plus how many surveys the case has had (`submissions`) |
| `dsats` | dissatisfied case | `case_id` is unique. Status: `open` → (M4: `in_review`, `actioned`), or `withdrawn` |
| `ingestion_runs` | run | Kind, status, time window, watermark, counts, retries, error |

Migrations live in `apps/api/drizzle/` and run automatically when the API starts. To change the schema, edit `schema.ts` and run `npm run db:generate -w apps/api`.

---

## How a poll works (`ingestion/service.ts`)

1. **Refresh the roster** (new hires, team moves).
2. **Pick the starting point:** the *high watermark*, meaning the newest `responded_at` from the last **successful** poll, **minus 60 minutes**. That overlap catches surveys that arrive late. The very first poll reads 200 days back.
3. **Read page by page**, following `next_cursor` to the end.
4. **Save each page in one transaction:** all of the page or none of it.
5. **Log the run.** The watermark only moves forward if the run succeeded. **A failed run is simply repeated next time**, so nothing is ever lost.

### The upsert: why there can't be duplicates (`ingestion/writer.ts`)
```sql
INSERT INTO survey_responses (...) VALUES (...)
ON CONFLICT (case_id) DO UPDATE SET ...
WHERE excluded.survey_id <> survey_responses.survey_id      -- a DIFFERENT survey
  AND excluded.responded_at >= survey_responses.responded_at -- that's at least as new
RETURNING case_id, is_dsat, (xmax = 0) AS inserted
```
- A **new case** is inserted.
- The **same survey read again** (the overlap) matches neither condition, so it's left alone and counted as *unchanged*.
- A **resubmission** (new survey for the same case) updates the row and adds 1 to `submissions`.
- An **older resubmission arriving late** can't overwrite a newer one.
- `xmax = 0` is a Postgres trick: rows that were freshly inserted have `xmax` 0, which is how the run log knows *inserted* from *updated*.

**Edge case found by a test:** Postgres refuses to update the same row twice in one statement. If a page contains a case twice, `latestPerCase()` merges them first, using a `Map` keyed by case and a `Set` of survey IDs already seen. A unit test caught a bug here: a repeated *earlier* survey was being counted as an extra submission.

### DSATs, in the same transaction
- The case is now a DSAT → create a DSAT assigned to the agent's manager, or re-open a withdrawn one.
- The case *was* a DSAT and the customer re-submitted with a good score → **withdraw** the open DSAT, so managers don't waste time on it.

### Surviving the vendor (`ingestion/vendor-client.ts`)
| Problem | What happens |
|---|---|
| `503` / `429` / `5xx` | Retry, waiting as long as `Retry-After` says |
| Network error / timeout (15 s) | Retry with **exponential backoff + jitter** (~0.5 s, 1 s, 2 s, plus random) |
| `401` wrong key | Fail at once with "check VENDOR_API_KEY" (retrying won't help) |
| One bad row in a page | That row is rejected and counted; the other 499 are kept |
| API crashes mid-run | At the next start, the run is marked `failed: Interrupted` |
| Two runs at once | The second gets `409 Conflict` |

---

## Endpoints (`routes/ingestion.ts`)

| Call | Who | What |
|---|---|---|
| `GET /api/ingestion/status` | anyone | Totals, last run, last success, schedule |
| `GET /api/ingestion/runs?limit=20` | anyone | Run history |
| `POST /api/ingestion/run` | admin token | Poll now |
| `POST /api/ingestion/backfill` `{"from","to"}` | admin token | Re-read a past window (doesn't move the watermark) |
| `POST /api/ingestion/csv` (CSV body) | admin token | Upload a CSV (same columns as `npm run generate`), with errors per line |

The admin token (`INGEST_ADMIN_TOKEN`) is temporary. **M3 replaces it with real logins and roles.**

## The web card
"Data ingestion" shows **how fresh the data is** ("Last updated 3 min ago"), the totals, and the last 5 runs, refreshing every 30 s. Freshness is shown first because v1's whole value was getting DSAT feedback to managers in about 20 minutes instead of 3 days.

---

## Try it

```bash
npm run dev:vendor     # terminal 1
npm run dev:api        # terminal 2: first poll runs ~3 s after start
npm run dev:web        # terminal 3: open http://localhost:5173
```

In PowerShell:
```powershell
# Add 5 surveys at the vendor, then poll now
curl.exe -X POST -H "Authorization: Bearer dev-vendor-key" "http://localhost:4010/admin/burst?count=5"
curl.exe -X POST -H "Authorization: Bearer dev-admin-token" http://localhost:4000/api/ingestion/run

# Upload a CSV
npm run generate
curl.exe -X POST -H "Authorization: Bearer dev-admin-token" -H "Content-Type: text/csv" --data-binary "@data/generated/responses.csv" http://localhost:4000/api/ingestion/csv
```
To see retries in action, restart the vendor with `VENDOR_FAILURE_RATE=0.3` in `.env` and watch the run's `retries` count. To start the database from scratch, stop the API and delete the `data/pglite` folder.

## Tests (60 in total; 30 are API tests)
**End to end** (real mock vendor over HTTP + real database):
- the first poll loads every case once, with DSATs routed to the right manager
- a second poll changes nothing
- late arrivals inside the overlap are caught
- a resubmission updates the case and withdraws its DSAT
- a flaky vendor is survived
- a wrong key gives a failed run with its reason, and the next poll recovers
- crashed runs are marked failed
- backfill reads only its window
- re-importing the same CSV changes nothing
- the routes need the admin token, validate input, and give `409` when busy

**Unit tests:** mapping and de-duping, CSV parsing (BOM, quotes, Japanese, line numbers), and the retry rules with a fake network.

CI runs the API tests **twice**: on PGlite and on a real Postgres 17 server.

## Measured locally
The first poll took ~0.7 s for 5,130 surveys over 11 pages: **5,100 cases** (the rest were resubmissions merged into their cases) and **738 DSATs**. Later polls only re-read the 60-minute overlap and insert just what's new. A restart keeps everything, with no duplicates.

## Interview talking points
- "Idempotent ingestion: every run is safe to repeat because the upsert's WHERE clause decides what counts as newer. The database enforces one row per case, not application code."
- "High watermark with an overlap window for late data, advanced only on success, so a failed run self-heals."
- "Retry only what's retryable, honour Retry-After, exponential backoff with jitter."
- "Each page is one transaction, so a crash never leaves half a page saved."
- "Same tests on PGlite and real Postgres in CI. I chose PGlite so the project runs on a low-memory laptop with zero setup."
