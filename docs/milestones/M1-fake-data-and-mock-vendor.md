# M1: Fake data and the mock survey vendor

**Goal:** give CSAT Pulse a realistic, safe source of survey data before any real feature is built.

v1 pulled surveys from a vendor API and v2 read them from a data warehouse. Both used real customer data, which a public portfolio can't contain. M1 replaces that source with two pieces:

1. **`packages/fake-data`**: a generator that invents an organisation and its surveys
2. **`apps/mock-vendor`**: a small web server that serves those surveys the way a real survey vendor's API would

From M2 on, CSAT Pulse treats the mock vendor exactly like a real third-party API.

```mermaid
flowchart LR
    G[fake-data generator<br/>seed 42] -->|5,000 history surveys| S[(ResponseStore<br/>in memory)]
    L[LiveFeed<br/>1 survey every ~5 min] -->|new surveys| S
    S --> A[Mock vendor API :4010]
    A -->|GET /v1/responses<br/>GET /v1/roster| I[M2: ingestion job]
    G -->|npm run generate| F[data/generated/*.json, *.csv]
```

---

## Part 1: the generator (`packages/fake-data`)

### What it makes
- **5 fictional BPO sites**: Manila, Kraków, Lisbon, Tokyo (Japanese) and Pune, each with 2 managers and 12 agents, so 60 agents in total
- **5,000 surveys over 6 months**: CSAT 1–5, effort (CES) 1–7, first-contact resolution, product, channel, and a comment in English or Japanese

### Patterns built in on purpose
Random scores alone would make flat, boring dashboards. Real support data has patterns, so the generator adds some:

| Pattern | How | Why it matters later |
|---|---|---|
| Some agents struggle, some shine | Each agent has a hidden `skill` (bell curve). Low skill means more DSATs, and more of them about knowledge or attitude | M5 "top agents by DSAT" has real outliers to find |
| Sites differ | `dsatFactor` per site (Pune 1.2, Kraków 0.85) | Site comparison charts show differences |
| An outage | 10 days where CloudVault DSATs spike, almost all `product_issue` | A spike for the trend chart and the AI's "weekly themes" to explain |
| Quieter weekends | Weekend times are kept only 40% of the time | Realistic daily volume |
| Resubmissions (~0.5%) | Same `case_id`, new `survey_id`, new scores | M2 must keep **one row per case**, as v2 did |
| Comments match the cause | Each DSAT driver has its own comment templates | M7 can measure whether the AI picks the right category |

### The hidden truth
Every generated survey carries `truth.driver`, the real root cause of a DSAT. The vendor API never sends it. `npm run generate` saves it to `ground-truth.json`. In M7 this becomes the answer key for testing the AI category suggestion, the same idea as the golden set in the RAG project.

### Key ideas in the code

**Seeded random numbers (`rng.ts`).** `Math.random()` gives different numbers every run. A seeded generator (mulberry32) gives the **same sequence for the same seed**, so seed 42 always produces exactly the same 5,000 surveys. That makes tests possible ("the DSAT rate is between 10% and 20%") and demos repeatable. Not for security: passwords and keys use `crypto`.

**Weighted choice (`rng.weighted`).** `[["chat", 5], ["phone", 3], ["email", 2]]` picks chat 50% of the time. It adds up the weights (10), picks a random point between 0 and 10, and walks through the options until it passes that point.

**Decide the outcome first, then make the details agree.** The generator first decides "is this a DSAT?" from a probability built from agent skill × site × channel + outage. Only then does it pick a CSAT score (1–2 for a DSAT), an effort score and a comment that fit. That keeps every survey consistent: there's never a CSAT of 5 with "the agent was rude".

**One random sequence, in a fixed order (`dataset.ts`).** The org, the times and the surveys all come from one generator, in the same order every time. Change the order and the data changes, which is why `generateDataset()` does it in one place.

---

## Part 2: the mock vendor (`apps/mock-vendor`)

### The API

| Call | What it does |
|---|---|
| `GET /health` | Is it up, and how many surveys it holds (no key needed) |
| `GET /v1/roster` | Sites, managers, agents |
| `GET /v1/responses?since=…&limit=…&cursor=…` | Surveys, oldest first, one page at a time |
| `POST /admin/burst?count=20` | Add surveys "now", for demos |

Every `/v1` and `/admin` call needs `Authorization: Bearer <VENDOR_API_KEY>`.

### It looks like a real vendor on purpose
- **Their format, not ours**: `snake_case`, nested `scores`, and only an `agent_id` (the name and site come from the roster). M2 has to map and join it, which is real integration work.
- **Paging with cursors**: up to 500 rows per call.
- **Failures on demand**: `VENDOR_FAILURE_RATE=0.2` makes 20% of calls return `503` with `Retry-After`, so M2's retry logic can be tested. Same lesson as Gemini's 503s on Day 27.
- **Late arrivals**: a survey can land earlier in the timeline than surveys already sent, just like real vendors whose data arrives late.

### Key ideas in the code

**Cursor paging (`store.ts`).** `?page=3` breaks when new rows arrive during paging: everything shifts and rows get skipped or repeated. Instead, each page returns `next_cursor`, an encoded "position of the last row you got" (time + survey ID). The next call continues **right after that row**, which stays correct as data grows. Stripe, Slack and GitHub page this way.

**Binary search (`store.ts`).** Finding where `since` starts in a sorted list: check the middle, throw away the half it can't be in, and repeat. About 17 steps for 100,000 rows instead of up to 100,000. The same search finds where to insert a late survey so the list stays sorted.

**Repeatable live feed (`live-feed.ts`).** New surveys are scheduled from a fixed anchor (today 00:00 UTC) with seeded gaps. On startup the vendor "catches up" on everything scheduled since midnight, and then a timer keeps going. Restarting at 3 PM recreates exactly the surveys an uninterrupted run would have had by 3 PM, so restarts never confuse the ingestion job. A test checks this: one big jump and many small steps give identical surveys.

**Safe key check (`app.ts`).** `timingSafeEqual` compares the API key in constant time. A normal `===` stops at the first wrong character, and an attacker can measure that timing to guess the key one character at a time.

**Validation at the edge.** Query parameters are checked with zod (`limit` 1–500, `since` a real date, the cursor one we made). Bad input gets a clear `400` instead of a crash, and `since` with a time zone (`+05:30`) is converted to UTC first.

**Fail fast on unsafe config (`config.ts`).** The vendor refuses to start in production with the well-known dev key.

---

## How to try it

```bash
npm run dev:vendor
```

Then, in a second terminal:

```bash
curl http://localhost:4010/health
curl -H "Authorization: Bearer dev-vendor-key" "http://localhost:4010/v1/responses?limit=2"
curl -H "Authorization: Bearer dev-vendor-key" "http://localhost:4010/v1/roster"
curl -X POST -H "Authorization: Bearer dev-vendor-key" "http://localhost:4010/admin/burst?count=5"
```

On Windows PowerShell, use `curl.exe` instead of `curl`, or open the URLs in Postman.

Write the data to files (they're git-ignored):
```bash
npm run generate                               # 5,000 surveys, 6 months, seed 42
npm run generate -- --surveys 20000 --seed 7   # bigger / different data
```

## Tests (35 in total, all offline)
- **Generator (15):** same seed gives the same data, every survey matches the vendor schema, IDs are unique and in time order, the DSAT rate is realistic, every DSAT has a driver, the outage spike is real (over 2.5× the normal DSAT rate), resubmissions keep the same agent, and CSV escaping works.
- **Vendor (15):** paging returns every survey exactly once at an odd page size, `since` is inclusive and accepts time zones, bad input gives 400, auth gives 401, failures give 503 with `Retry-After`, burst works, the live feed is the same however it's advanced, and production refuses the dev key.
- **API (5):** from M0.

## What M2 does with this
The ingestion job in the API will call `/v1/roster` and `/v1/responses` every few minutes and follow cursors to the end. It will retry `503`s with backoff, re-read a small overlap window to catch late arrivals, and **upsert on `case_id`** into Postgres, so resubmissions and repeated runs never create duplicates.

## Interview talking points
- "I can't demo real customer data, so I built a seeded generator with realistic patterns (skill, site, outage, resubmissions) and a hidden ground truth for evaluating the AI later."
- "The mock vendor behaves like a real one: auth, cursor paging, failures and late arrivals. So the ingestion code is built for production problems, not the happy path."
- "Cursor paging over offset paging, and why." "Binary search for both lookups and sorted inserts."
- "Restarting the mock is repeatable because the live feed is a seeded schedule from a fixed anchor."
