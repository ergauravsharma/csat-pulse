# M6: Coaching emails and the fix library

**Goal:** close the loop. In M4 a manager works out what went wrong and QA approves it. Until now that lesson stayed in the database. M6 sends it to the two places it's useful:

1. **The agent's inbox.** When QA approves, the agent gets an email: what the customer said, what went wrong, how to avoid it next time, and how other teams fixed the same issue. Their manager is copied.
2. **A shared fix library.** Every approved review becomes a searchable lesson for every site, with no names in it. While a manager picks a category on a new DSAT, the page shows how others handled it.

v2 had a manual "email the agent" button that called the mail server inside the web request: if SMTP was slow the page hung, and if it failed the email was simply lost. v3 uses the **transactional outbox** pattern instead.

```mermaid
sequenceDiagram
    participant QA
    participant API
    participant DB as Database
    participant S as Email sender (every 10 s)
    participant M as Mail server
    QA->>API: POST /dsats/:id/review (approve)
    API->>DB: BEGIN
    API->>DB: update DSAT (approved, version+1)
    API->>DB: insert audit event
    API->>DB: insert email_outbox row (pending)
    API->>DB: COMMIT (all three, or none)
    API-->>QA: 200 (no waiting for email)
    S->>DB: claim due rows (lease, SKIP LOCKED)
    S->>M: send
    alt accepted
        S->>DB: status = sent, timeline "email sent"
    else error
        S->>DB: attempts+1, next try in 1 / 5 / 30 / 120 min
    end
```

---

## The transactional outbox (`emails/outbox.ts`, `emails/sender.ts`)

**The problem it solves.** "Save to the database, then send the email" has two ways to go wrong:
- the save works and the email fails → the agent never hears about it, and nobody knows
- the email goes out and then the save is rolled back (e.g. a 409 conflict) → the agent is coached on a review that was never approved

**The fix.** Approving and *queueing* the email are one database transaction (`updateWithVersion(..., alsoInTransaction)` in `dsats/workflow.ts`). Both happen or neither does. Actual delivery happens later, in the background, from the `email_outbox` table.

**The sender, step by step:**
1. **Claim:** one `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 20)` pushes the due emails' `next_attempt_at` 5 minutes ahead (a *lease*). If two API servers run at once, `SKIP LOCKED` stops them grabbing the same row, and the lease stops a second sender picking it up while the first is still sending.
2. **Send** through a `MailTransport`.
3. **Record:** `sent` (+ an `email_sent` event in the DSAT's timeline), or a failure with the error and a longer wait: 1, 5, 30, then 120 minutes. After 5 failures the status becomes `failed` and an admin can press **Retry**.

**Delivery is "at least once".** If the server dies after the mail server accepted the email but before we record it, the lease runs out and it's sent again. For a coaching email, a rare duplicate is far better than a silent loss. (Exactly-once delivery to an outside system isn't possible without the receiver's help.)

**Idempotency.** A unique index on `(kind, dsat_id)` plus `ON CONFLICT DO NOTHING` means one coaching email per DSAT, even if the code runs twice.

## Transports (`emails/transport.ts`)

| Transport | When | What it does |
|---|---|---|
| `LogTransport` | `SMTP_URL` empty (default) | prints one line per email to the API console; the full email is on the **Emails** page |
| `SmtpTransport` | `SMTP_URL=smtp://localhost:1025` | real SMTP via Nodemailer. Locally that's **Mailpit** (`npm run db:up`), which catches everything: read it at http://localhost:8025 |
| `MemoryTransport` | tests | keeps messages in a list; can be told to fail the next N sends |

The sender only knows the small `MailTransport` interface, so moving to a provider's API later (SES, SendGrid) is one new class.

## The email itself (`emails/templates.ts`)

- **Plain text + HTML.** HTML uses inline styles only (mail apps ignore `<style>` blocks).
- **English or Japanese**, following the case's language (Tokyo cases are Japanese), including the category names.
- **Security:** the customer's comment and the manager's notes are typed by people, so every one goes through `escapeHtml()` before it touches the HTML. A comment like `<script>…` or `<a href="…">` arrives as visible text. The Emails page also shows the preview in an `<iframe sandbox="">` with no scripts, forms or navigation allowed (a second safety net).
- **"How others fixed the same issue":** up to 2 other approved coaching notes from the same category. Each tip appears once (teams reuse wording), and a tip identical to this email's own advice is left out. Only the note travels, never who wrote it or who it was about.
- Agent no longer in the roster → no address → the approval still succeeds and the timeline says `No coaching email` with the reason.

## The fix library (`fixes/library.ts`, `GET /api/fixes`)

**What's shared, and with whom.** Every signed-in role, every site: a fix found in Manila helps Pune. So the library carries **no people**: no agent, manager or customer, no comment, no case number. The `dsatId` link is filled in only when that DSAT is inside *your* scope (M3), so you can open your own team's cases from it. Tests check that no agent email, name field or case ID appears in the response.

**Search: two kinds at once**

| | Full-text search | Substring search |
|---|---|---|
| SQL | `to_tsvector('english', …) @@ websearch_to_tsquery('english', q)` | `… ILIKE '%q%'` (with `%` and `_` escaped) |
| Good at | word forms: "refund" finds "refunded", "refunds"; ranking by relevance (`ts_rank`) | Japanese (the English stemmer can't split it), partial words ("escal") |
| Index | GIN on the `to_tsvector(...)` expression | GIN with `gin_trgm_ops` (the `pg_trgm` extension) |

A row matches if either matches. Results are ordered by relevance, then newest. Category filters include everything under the category (picking **Billing** finds **Billing › Charged twice**).

**Measured, not assumed** (Postgres 16, 50,000 approved DSATs, a word found in 50 of them):

| Plan | Time |
|---|---|
| Full-text alone, with its index | 0.08 ms |
| Full-text alone, index off (sequential scan) | 168 ms |
| Full-text **OR** substring, with only the full-text index | 189 ms (the `ILIKE` side forced a full scan) |
| Full-text **OR** substring, with **both** indexes (`BitmapOr`) | **0.9 ms** |

The third row is why the trigram index exists. I first added only the full-text index; `EXPLAIN ANALYZE` showed the `OR ILIKE` part made Postgres ignore it. One limit: `pg_trgm` needs at least 3 characters to narrow the search, so a 2-character Japanese word like 返金 still finds the right rows but reads the whole index.

**Paging** is by position (`offset`), because results are ordered by relevance, which has no stable "after this row" value. Fine for a library people read a page or two of; the DSAT queue (M4) keeps its exact keyset paging.

**Known limit:** a manager *could* type an agent's name into a root cause. The library can't fully stop that. The page says names are left out, and M7 (AI) could flag or redact names before a fix is shared.

## API added

| Endpoint | Who | What |
|---|---|---|
| `GET /api/fixes?q=&categoryId=&driver=&product=&limit=&cursor=` | every signed-in role | the fix library |
| `GET /api/emails?status=&cursor=` | admin, site admin, manager, QA (scoped) | emails newest first + counts per status |
| `GET /api/emails/:id` | same | the full email (text + HTML); out of scope = 404 |
| `POST /api/emails/:id/retry` | admin, site admin | a failed email goes back in the queue |
| `POST /api/emails/send-now` | admin, site admin | run the sender now instead of waiting |

Viewers can't see coaching emails: they are about named agents.

New settings (all optional, documented in `.env.example`): `SMTP_URL`, `EMAIL_FROM`, `EMAIL_SEND_EVERY_SECONDS` (default 10).

Migration `0004`: `email_outbox` table, `pg_trgm`, and the two GIN indexes. PGlite loads `pg_trgm` as an add-on in `db/client.ts`; real Postgres (and Neon) has it built in.

## Web

- **Fix library** (`#/fixes`, everyone): search box (searches 300 ms after you stop typing), driver and reason filters, cards with "What went wrong" and "How to avoid it", and **Open the DSAT** for your own cases.
- **Emails** (`#/emails`): All / Waiting / Sent / Failed with counts; click a row to preview **as the agent sees it** or as plain text, with To, Cc, status, last error and a link to the DSAT. Admins get **Retry** and **Send waiting emails now**.
- **DSAT page:** after picking a category, "How others handled this category" shows up to 3 approved tips. **Use as a start** adds one to the coaching note (it never replaces what you typed).
- **Timeline:** new steps: *Coaching email queued*, *sent*, *failed*, or *No coaching email*.

## Try it

1. Start the three apps as usual. The API prints `Emails: console log (no SMTP_URL)`.
2. As a **manager** (e.g. tomasz.cruz@northgate.example): open a DSAT, pick **Billing › Charged twice**, fill in the rest, **Submit for QA**.
3. As **qa.mnl@demo.example**: **Waiting for QA** → open it → **Approve**. The timeline shows *Coaching email queued*.
4. Within 10 seconds the API console prints `[email] to … : Coaching for case …`, and the timeline adds *Coaching email sent*.
5. As **admin@demo.example** → **Emails** → click the row: the email as the agent sees it. Tokyo cases come out in Japanese.
6. **Fix library:** search `refund`, then `refunds` (same results: word forms), then `escal` (partial word).
7. Open another DSAT as the manager and pick **Billing › Charged twice**: your earlier fix appears as a suggestion.
8. Optional, with Docker: `npm run db:up`, set `SMTP_URL=smtp://localhost:1025` in `.env`, restart the API, approve another DSAT, and read it at http://localhost:8025.

## Tests: 106 API tests (20 new), on PGlite and Postgres

- **One transaction:** approving queues exactly one email (right To and Cc, right content); sending back or a stale approval (409) queues nothing; a database trigger that makes queueing fail **rolls the approval back** too (still pending, same version, nothing in the timeline); queueing twice gives one email.
- **Content:** a `<script>` comment and an `<a href>` note are escaped in the HTML but kept as written in the text; Tokyo → Japanese subject and categories; other teams' tips appear once and never repeat the email's own advice; an agent missing from the roster → `email_skipped`, approval still fine.
- **Delivery:** fails twice then sends, with the 1- and 5-minute waits checked on a test clock; gives up after 5 tries with `email_failed` in the timeline; the manager can't retry, the admin can (and only failed emails); **two senders at once deliver each email exactly once** (on Postgres this runs with real concurrency).
- **Emails API:** scoped (other team = not listed, 404 on detail; viewer = 403), paging.
- **Fix library:** only approved work; no names or case numbers in the response; "refund" finds "refunded"; Japanese and partial words; category includes sub-categories; shared across sites but the DSAT link only in your scope; viewers can read, anonymous gets 401; paging and a bad cursor (400).

Plus a browser run: 19 approvals → 19 emails sent through the console transport, the Japanese email previewed, the fix library searched, and suggestions on the DSAT page.

## Interview talking points

- "I used the **transactional outbox** pattern: the email is queued in the same database transaction as the approval, so you can't have one without the other, and a background sender delivers with retries and exponential backoff. I proved the rollback with a test that makes the insert fail."
- "Multiple API instances are safe: the sender claims rows with `FOR UPDATE SKIP LOCKED` plus a lease, and a test runs two senders at once on real Postgres. Delivery is at-least-once on purpose, and I can explain why exactly-once isn't possible with an external mail server."
- "Everything people type is HTML-escaped before it goes into an email, and the preview runs in a sandboxed iframe."
- "For search I combined Postgres full-text (stemming, ranking) with trigram substring matching (Japanese, partial words). `EXPLAIN ANALYZE` showed the `OR ILIKE` defeated the first index (189 ms); adding a trigram index let Postgres combine both with a BitmapOr (0.9 ms)."
- "The fix library is shared across sites but anonymised, and the case link respects the same access scope as everything else."
