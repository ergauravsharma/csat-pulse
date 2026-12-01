# M4: The DSAT workflow

**Goal:** turn each DSAT from a complaint in a list into **a finished piece of work**. The manager works out what really went wrong, files it under a category, writes how the agent or team will improve, and submits it. QA then checks the work and approves it or sends it back. Every step is recorded.

This was the core of v2 ("Upswing"): 3-level root-cause tagging in English and Japanese, coaching notes, and a QA view. v3 rebuilds it with clear rules enforced by the API, safe saving, and a full audit trail.

```mermaid
stateDiagram-v2
    [*] --> open: ingestion (CSAT 1-2)
    open --> in_review: manager saves
    in_review --> actioned: manager submits (QA: pending)
    actioned --> approved: QA approves
    actioned --> in_review: QA sends back with a note
    open --> withdrawn: customer re-submits a good score
    withdrawn --> open: another low score
```

---

## Who does what (`dsats/workflow.ts`)

| | Save / submit | QA review | See |
|---|---|---|---|
| **Manager** | ✓ their team | | their team |
| **Site admin** | ✓ (covers absences) | ✓ | site |
| **QA** | | ✓ | site |
| **Admin** | ✓ | ✓ | all |
| **Viewer** | | | site |

The rules, all checked by the API (the page only shows buttons that will work):
- **Scope first** (from M3): a DSAT outside your scope is `404`, even when you try to save it.
- You can **only work** DSATs that are `open` or `in_review`. An actioned DSAT is locked (`409`) until QA sends it back.
- **Submitting needs everything:** a category, "could the agent have prevented it?", a root cause (10+ characters) and a coaching note (10+ characters). If anything is missing, the API answers `400` with a **list of what's missing**, and the page shows it.
- **Four-eyes rule:** nobody can approve their **own** work. A site admin who submitted a DSAT can't review it; someone else has to.
- **Sending back needs a note** saying what to change. It appears in a red box on top of the manager's form, and the queue shows "N returned by QA".
- **Withdrawn DSATs are read-only.**

## Safe saving: optimistic locking
Each DSAT has a `version` number that goes up with every change. A save sends the version it loaded, and the update runs as:
```sql
UPDATE dsats SET ..., version = version + 1 WHERE id = $id AND version = $loaded
```
If someone saved in between, the `WHERE` matches nothing, and the API answers **`409`: "Someone else changed this DSAT… Reload"** instead of silently overwriting their work. There's a test where a site admin and a manager edit the same DSAT, and the site admin's text survives.

*Found while testing in the browser:* when **Submit** first saves your edits and the submit is then refused (say the note is too short), the page must keep the **new** version. Otherwise your next try would be wrongly refused as a conflict. Fixed, and checked with two fresh end-to-end runs.

## Categories (`dsats/categories.ts`, `routes/categories.ts`)
A 3-level tree: **driver › reason › sub-reason**, with **English and Japanese** labels.
- **Level 1 = the 7 drivers** (product issue, policy, wait time, agent knowledge, agent soft skills, transfer, billing). They're fixed because the reports (M5) and the AI evaluation (M7) depend on them. Admins can rename them but not switch them off.
- 29 categories to start, created once at startup. Admins add reasons and sub-reasons, rename, re-order, and **switch off**. **Nothing is ever deleted**, so DSATs already filed under a category keep its label.
- The DSAT stores the chosen category **and** its top-level `driver`, so reports don't have to walk the tree.
- Picking an agent-related driver (knowledge, soft skills) pre-selects **"Yes, agent-controllable"**. The manager can change it.
- **Tokyo users start in Japanese.** Anyone can switch with **EN / 日本語** in the header, and the choice is remembered in the browser.

## Audit trail (`dsat_events`)
One row for everything that happens: created, re-opened and withdrawn (by the system, during ingestion), plus started, saved ("Changed category, root cause"), submitted, approved and returned (with QA's note). Rows are never updated or deleted, so **"who changed this, and when?"** always has an answer. It's shown as the **Timeline** on each DSAT.

## The queue (`GET /api/dsats`)
- **Tabs** with live counts: **To do** (open + in progress), **Waiting for QA**, **Approved**, **Withdrawn**. QA users start on "Waiting for QA".
- Filters: driver, and **oldest first** (the default, for working through a backlog) or newest first. Filters can only narrow your scope: `managerId=M-LIS-1` as a Manila manager returns nothing.
- The counts come from **one query**, using Postgres's `count(*) FILTER (WHERE …)` for all five numbers.
- Paging uses the same exact cursor as M3, now for both directions. A cursor from one sort order is refused with the other.

## API added

| Call | What |
|---|---|
| `GET /api/dsats?tab=&driver=&sort=&cursor=` | The queue |
| `GET /api/dsats/counts` | Tab numbers |
| `GET /api/dsats/:id` | Survey, analysis, QA, timeline, and **what you may do** (`allowed.work`, `allowed.review`) |
| `PATCH /api/dsats/:id` | Save a draft (only the fields that changed, plus `version`) |
| `POST /api/dsats/:id/action` | Submit for QA |
| `POST /api/dsats/:id/review` | `{decision: "approve" or "return", note}` |
| `GET / POST / PATCH /api/dsat-categories` | The tree (editing is admin only) |

## Web
- **Navigation:** Home · DSAT queue · Categories (admins), with a small hash-based router (`router.tsx`, about 30 lines, no new library).
- **Queue page** with tabs, filters and "Load more"; click a row to open it.
- **DSAT page:**
  - the customer's comment and all the survey facts
  - the manager's form: a picker that narrows driver → reason → sub-reason, controllable, root cause and coaching note with character counters, **Save draft** and **Submit for QA**
  - QA's **Approve** and **Send back**
  - the timeline
- **Categories page:** an indented tree with English and Japanese labels, Save, switch on or off, and "+ Add reason".

## Try it
1. Sign in as **Tomasz Cruz** (MNL manager) → **DSAT queue**: To do 94, oldest first. Open the top one.
2. Pick **Billing › Charged twice**, write a root cause and a coaching note, then **Submit for QA**. Try submitting with a short note first to see the list of what's missing.
3. **Sign out** → **qa.mnl@demo.example** → **Waiting for QA** → open it → **Send back** with a note.
4. Back as Tomasz: the queue says "1 DSAT was returned". Fix it and resubmit.
5. As QA: **Approve**. The timeline shows all 9 steps.
6. Sign in as a **Tokyo manager**: the categories are in Japanese.
7. As **admin@demo.example** → **Categories**: add a reason, switch one off, rename one.

## Tests: 67 API tests (12 new), on PGlite and Postgres
- **Full flow:** open → in_review → actioned → approved, with the exact timeline. QA sends it back with a note → the manager fixes and resubmits → the old note moves into the timeline.
- **Rules:**
  - submitting with nothing filled in lists 4 missing items
  - a stale version gives `409` and the other person's text is kept
  - four-eyes: the site admin can't approve their own work, QA can
  - each role is limited to its own job (viewer and QA can't work DSATs; other teams and sites get 404; managers can't review)
  - a withdrawn DSAT is read-only
- **Queue:** each tab count equals its list total, and they add up to everything in scope; oldest-first order; cursors can't be mixed between sorts; filters narrow but never widen.
- **Categories:** 7 drivers with Japanese labels, seeding is idempotent, admin-only editing, no 4th level, drivers can't be switched off, and switched-off categories can't be saved.

Plus two fresh browser runs of the whole manager → QA → return → resubmit → approve flow, with no console errors.

## Interview talking points
- "A state machine enforced by the API: the page asks the API what this user may do and just renders it. Rules live in one place."
- "Optimistic locking with a version column: concurrent edits get a 409 and a reload, never a silent overwrite. I also found and fixed a client-side stale-version bug through end-to-end testing."
- "Four-eyes review, required notes on send-back, and an append-only audit log."
- "A category tree with stable top-level codes for analytics, editable lower levels, soft-delete only, bilingual EN/JA labels as v2 had."
