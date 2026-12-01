# M3: Logins and access per site

**Goal:** everyone signs in, and **each person sees only the data their role allows**. A Manila manager sees their own team's DSATs, a Lisbon viewer sees Lisbon, and only the admin sees every site. The rule is enforced in one place on the server, so no URL trick or page edit can get around it.

v2 had 10 roles, mostly one copy per partner site ("QA Romania", "QA Sofia"…). v3 has **5 job-based roles plus a site on each user**, so adding a site is a data change, not a code change.

| Role | Sees | Can also |
|---|---|---|
| **Admin** | every site | run ingestion (poll now, backfill, CSV), see run history |
| **Site admin** | their whole site | (M4+: manage the site) |
| **Manager** | **their own team** at their site | (M4: work their DSATs) |
| **QA** | their whole site | (M4: review managers' work) |
| **Viewer** | their whole site | read only |

```mermaid
flowchart LR
    B[Browser] -->|cookie: csat_session| O[checkOrigin<br/>CSRF guard]
    O --> L[loadUser<br/>session -> user -> scope]
    L --> R{route}
    R -->|requireAuth| D[GET /api/dsats]
    R -->|requireRole admin| I[POST /api/ingestion/run]
    D -->|WHERE responsesInScope| DB[(database)]
```

---

## Signing in (`auth/`)

**Passwords: scrypt (`passwords.ts`).** We never store a password. We store `scrypt$N$r$p$salt$hash`:
- a **random salt per user**, so two people with the same password get different hashes
- scrypt is **deliberately slow and memory-hungry** (~32 MB per check), so a stolen database can't be brute-forced quickly
- it's built into Node, so there's nothing native to compile on Windows (unlike bcrypt)
- the check uses **constant-time comparison**

**Sessions, not JWTs (`sessions.ts`).** The plan said JWT. I chose server-side sessions because a JWT stays valid until it expires, even after logout or after an admin disables the user. A session row can be deleted, and the user is out **on their next request** (there's a test for exactly that).
- The cookie holds 256 random bits. The database stores only the **SHA-256 hash** of that token, so a leaked database can't be used to log in.
- Cookie flags: **httpOnly** (JavaScript can't read it, so an XSS bug can't steal it), **SameSite=Lax** (not sent on other websites' POSTs), and **Secure** in production (HTTPS only).
- Sessions last 7 days (`SESSION_DAYS`). Expired ones are deleted every hour.

**Login hardening (`routes/auth.ts`, `rate-limit.ts`):**
- **One message for every failure** ("Invalid email or password"), whether the email doesn't exist, the password is wrong, or the user is disabled. This avoids revealing which emails have accounts.
- **Same timing too:** an unknown email still runs one scrypt check against a dummy hash, so response time can't reveal it either.
- **5 failed attempts in 15 minutes** for an email from one address → `429` with `Retry-After`. During the lockout, even the right password is refused.
- Emails are compared lower-case.

**CSRF guard (`middleware.ts → checkOrigin`).** On top of SameSite cookies, any POST/PUT/PATCH/DELETE whose `Origin` header names another website is refused with `403`.

## Who sees what (`auth/scope.ts`): the core of M3

```ts
scopeFor(user)
  admin                    -> { kind: "all" }
  site_admin / qa / viewer -> { kind: "site", siteCode }
  manager                  -> { kind: "team", siteCode, managerId }
  missing site or team     -> { kind: "none" }   // fail closed: sees nothing
```
`responsesInScope(scope)` turns that into **one SQL condition**, and **every query that reads survey data adds it**: the DSAT list, a single DSAT, and the ingestion totals. Rules:
- **The scope comes from the session, never from the request.** `?siteCode=LIS` is simply ignored (tested).
- **Another site's DSAT answers `404`, not `403`.** Saying "forbidden" would confirm the DSAT exists.
- **Fail closed.** A manager login without a team, or a site role without a site, sees nothing rather than everything.
- **Run history is admin-only.** Its numbers ("+5,173 new") are company-wide, so non-admins get their **own** totals plus "Last updated …", not the run log. I spotted this one in the manager's screenshot.

## New endpoints

| Call | Who | What |
|---|---|---|
| `POST /api/auth/login` | anyone | Email + password → session cookie |
| `POST /api/auth/logout` | signed in | Ends this session |
| `GET /api/auth/me` | signed in | Who am I + what can I see ("Your team at MNL") |
| `GET /api/auth/demo-accounts` | anyone, only if `DEMO_USERS` is on | Demo logins for the login page |
| `GET /api/dsats?status=open&limit=25&cursor=…` | signed in | DSATs **in your scope**, newest first, paged |
| `GET /api/dsats/:id` | signed in | One DSAT (404 outside your scope) |

Changed: `/api/ingestion/status` now needs a login, and its totals are scoped. `/runs` and the actions need the **admin role**. M2's shared `INGEST_ADMIN_TOKEN` is gone.

**Paging** uses a cursor of `(responded_at, id)`, compared as a pair in SQL: `(responded_at, id) < ($t, $id)`. Two DSATs at the same second can't be skipped or repeated.

## Demo logins (`auth/demo-users.ts`)
With `DEMO_USERS` on (the default outside production), the API creates:
- `admin@demo.example`
- per site: `siteadmin.<site>@`, `qa.<site>@`, `viewer.<site>@demo.example`
- a manager login for every manager in the roster, using their roster email

That's **26 accounts**, all with the password `DEMO_PASSWORD` (default `demo-pass-123`). Creation is idempotent and re-runs after every roster sync, so new managers get a login automatically. The login page lists them, grouped by site. Click one to sign in as that person.

## Database
Migration `0001_auth` adds two tables:
- `users`: email unique, scrypt hash, role, site, manager link, `active`, `is_demo`, last login
- `sessions`: SHA-256 of the token, user, expiry, last seen; deleted with the user

## Web
- **Login page** with the demo account buttons.
- **Header** showing who you are and what you see ("Manager · Your team at MNL") and **Sign out**.
- **Open DSATs** card: the 10 newest in your scope plus the total. The Site column appears only for admins.
- **Data ingestion:** totals are yours; admins also get **Run now** and the run history.
- If any call comes back `401` (session expired, user disabled), the page returns to the login screen.

## Try it
```bash
npm run dev:vendor     # terminal 1
npm run dev:api        # terminal 2: creates the admin login, then the rest after the first poll
npm run dev:web        # terminal 3: http://localhost:5173
```
1. Click **Manager → Tomasz Cruz** (MNL). You get **98 open DSATs**, all his team's, and no Run now button.
2. **Sign out**, then click **siteadmin.mnl@demo.example**. You see both Manila managers' DSATs.
3. **Sign out**, then click **admin@demo.example**. You see all 740 and a Site column. Press **Run now**.
4. Reload the page: you stay signed in (the cookie lasts 7 days).

## Tests: 55 API tests, run on PGlite and on real Postgres
- **Scoping** (`scoping.test.ts`):
  - a manager gets only their team, across every page
  - a site admin gets both managers at their site, and nothing else
  - viewer and QA get only their site; the admin gets all 5 sites
  - URL tricks are ignored
  - another site's DSAT gives 404
  - the five site admins' totals add up exactly to the admin's
  - run history is admin-only; anonymous calls get 401
- **Logins** (`auth.test.ts`):
  - hashes are salted and never contain the password
  - the cookie is HttpOnly and SameSite=Lax
  - the same error for a wrong password and an unknown email
  - logout really ends the session; expired sessions fail
  - disabling a user logs them out immediately
  - 5 failures → 429, and even the right password is refused
  - CSRF from another origin → 403
  - 26 demo accounts, idempotent

## Measured locally
A fresh start created the admin login, then 25 more after the first poll (5,173 cases, 740 DSATs). Results in a real browser:
- Manila manager Tomasz Cruz sees **98** open DSATs, all his team's, and no admin controls
- the admin sees **740**, can **Run now**, and stays signed in after a reload
- no console errors

## Interview talking points
- "Authorisation is one function that turns the session into a SQL condition, applied to every query. It's never taken from the request, and it fails closed."
- "404 instead of 403 for out-of-scope records, so the API doesn't confirm what exists."
- "Server-side sessions over JWTs: logout and deactivation are immediate. Tokens are hashed at rest; cookies are httpOnly, SameSite and Secure."
- "Login hardening: uniform errors and timing, rate limiting per account and IP, a CSRF origin check."
- "v2 had 10 site-specific roles. I replaced them with 5 job roles plus a site, so adding a partner site is data, not code."
