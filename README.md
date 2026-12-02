# CSAT Pulse

**CSAT/DSAT analytics for support teams.** CSAT Pulse pulls in customer survey results, sends every dissatisfied survey (DSAT) to the right manager, records the root cause and coaching, and shows which problems keep coming back. AI suggests the DSAT category and summarises the week's themes, with a keyword-rules fallback so everything works without a key.

> **Status:** M7 done (AI category suggestions with a keyword-rules fallback, weekly themes, and an evaluation with a regression gate; works with or without a Gemini key). See the [roadmap](#roadmap) and the [milestone notes](docs/milestones/).
> All data in this project is **fake**, generated for the demo.

---

## Why this exists: v1 → v2 → v3

I built and ran a CSAT/DSAT platform for a global support organisation between 2021 and 2024. It was used by about 56 managers across 15 offices and 21 partner BPO sites, and handled 1,000+ DSATs a month.

| | What it did | What I learned |
|---|---|---|
| **v1 (2021)** | Pulled surveys from the vendor API every 20 minutes into dashboards for each partner site. DSAT feedback now reached managers in about 20 minutes instead of 3 days. | I copied the whole app once per partner (4 copies), so every fix had to be made 4 times. |
| **v2 (2021–2024)** | Moved to a data-warehouse feed. Added DSAT routing, 3-level root-cause tagging, coaching notes, QA review and fiscal reports. | It worked, but I built it alone with no code review. It had secrets in git, an 1,800-line route file, no tests and no types. |
| **v3 (this repo)** | Rebuilt from scratch: one codebase for every site, typed end to end, tested, CI, AI features. | — |

What v3 does differently:
1. **One codebase, many sites.** Access is decided by each user's site and role, not by copying the app. 5 job roles + a site per user, instead of v2's 10 site-specific roles.
2. **No secrets in git.** Only `.env.example` is committed, and settings are validated at startup.
3. **Layered code.** Routes → services → data, with one router per feature.
4. **Aggregation in the database** (SQL `GROUP BY`), not loops in JavaScript.
5. **Types end to end.** The zod schemas in `packages/shared` are used by both the API and the web app.
6. **Tests and CI** on every push.
7. **Safe to re-run ingestion.** Records are upserted on case ID, so a back-fill never creates duplicates. A failed run simply repeats next time.

## Architecture

```mermaid
flowchart LR
    V[Mock survey vendor<br/>apps/mock-vendor] -->|poll every few min| I[Ingestion job]
    I -->|upsert on case_id| DB[(PostgreSQL)]
    W[React web app] -->|/api| A[Express API]
    A --> DB
    A -->|DSAT emails| M[Mailpit]
    A -->|suggest category, summaries| G[Gemini]
```

## Tech stack

| Layer | Choice |
|---|---|
| Web | React 19, TypeScript, Vite |
| API | Node 22, Express 5, TypeScript, zod |
| Shared | `packages/shared`: zod schemas + types used by both sides |
| Data | PostgreSQL + Drizzle ORM. Locally: PGlite (Postgres in-process, zero setup); CI/production: a Postgres server |
| Email | Transactional outbox + background sender; Nodemailer → Mailpit locally, or console log with no SMTP (M6) |
| AI | Gemini via `@google/genai`, JSON schema output, daily budget, keyword-rules fallback, golden-set eval (M7) |
| Quality | Vitest + supertest, GitHub Actions CI |

## Project layout

```
csat-pulse/
├── apps/
│   ├── api/          Express API: auth/ (sessions, roles, scopes), dsats/ (workflow, categories), reports/, emails/ (outbox, sender), fixes/, ai/ (rules, Gemini, themes, eval), db/, ingestion/, routes/
│   ├── web/          React front end (Vite), hand-made SVG charts
│   └── mock-vendor/  fake third-party survey API (auth, cursor paging, failures, live feed)
├── packages/
│   ├── shared/       types and schemas shared by every app, fiscal calendar, CSV
│   └── fake-data/    seeded generator: org, surveys with realistic patterns, CSV export
├── docs/milestones/  what each milestone built and why
├── docker-compose.yml   Postgres + Mailpit for local development
└── .env.example         every setting, documented
```

## Run it locally

You need Node 22+. That's all: the database (PGlite) runs inside the API, so there's no Docker to install.

```bash
npm install                # installs every workspace
cp .env.example .env       # Windows PowerShell: copy .env.example .env
npm run dev                # API :4000 + web :5173 + mock vendor :4010
```

Open http://localhost:5173 and sign in. The login page lists **demo accounts for every role** (password `demo-pass-123`). Try a manager, then the admin, to see access per site in action.

Low on memory? Run each app in its own terminal instead: `npm run dev:api`, `npm run dev:web`, `npm run dev:vendor`.

| Command | What it does |
|---|---|
| `npm run dev` | Start API, web and mock vendor together, all reload on save |
| `npm run dev:api` / `dev:web` / `dev:vendor` | Start just one of them |
| `npm run generate` | Write a fake data set to `data/generated/` (JSON + CSV); add `-- --surveys 20000 --seed 7` to change it |
| `npm test` | Run all tests |
| `npm run typecheck` | Type-check every package |
| `npm run build` | Production build of API and web |
| `npm run db:up` / `db:down` | Optional: Postgres + Mailpit in Docker (then set `DATABASE_URL`) |
| `npm run db:generate -w apps/api` | After changing `apps/api/src/db/schema.ts`: create a migration |

## Roadmap

- [x] **M0:** project setup, API health check, web shell, CI
- [x] **M1:** fake data generator + mock survey vendor API ([notes](docs/milestones/M1-fake-data-and-mock-vendor.md))
- [x] **M2:** ingestion job (poll, upsert, back-fill, CSV upload, run log) ([notes](docs/milestones/M2-ingestion.md))
- [x] **M3:** login + multi-site role-based access ([notes](docs/milestones/M3-logins-and-access.md))
- [x] **M4:** DSAT workflow (manager queue, root-cause tagging, coaching, QA review) ([notes](docs/milestones/M4-dsat-workflow.md))
- [x] **M5:** reports, fiscal calendar, CSV exports ([notes](docs/milestones/M5-reports.md))
- [x] **M6:** coaching emails + searchable fix library ([notes](docs/milestones/M6-emails-and-fix-library.md))
- [x] **M7:** AI category suggestions + weekly themes + evaluation ([notes](docs/milestones/M7-ai-suggestions-and-themes.md))
- [ ] **Later (AI):** coaching-note drafts, "ask your CSAT data" with safe query templates
- [ ] **M8:** deploy, demo logins, screenshots, demo video

## License

MIT
