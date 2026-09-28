# ARGAMAN — Performance Targets

Status: implementation-time document. Every number here is a **technical
budget**, not a commitment to any customer. No document in the frozen
specification states a performance requirement, and none is invented here: a
target that appears in a contract because an engineer wrote it in a file is
worse than no target at all.

What these numbers are for: deciding whether something has got worse. A budget
that is exceeded is a question to investigate, not a breach.

---

## 1. What is measured, and where

**Measured on Staging since 2026-09-23.** `tests/e2e/admin/timing.spec.ts`
loads the main screens twice, cold and warm, through a real browser on every
Staging deploy and from a laptop in Israel, and records two moments per load:
*appears* (first contentful paint) and *clickable* (the load event). It is a
table, never a gate — a number asserted from a CI runner measures the runner.
The deploy job files the table in `staging_e2e.reports`.

### The one-day story: 2026-09-22 → 2026-09-23

The 2026-09-22 QA round found every screen slow. The Supabase logs of that
session showed why, and none of it was the database (every application query
averaged under 5 ms):

| Layer | 2026-09-22 (before) | 2026-09-23 (after) |
|---|---|---|
| Where the Next.js server ran | Washington (`iad1`, Vercel's default) — the database and Auth are in Frankfurt | Frankfurt (`fra1`), a Vercel project setting the owner changed |
| Where the api function ran | `us-east-1`, beside the caller; every token check and every query crossed the Atlantic | `eu-central-1`, beside the database |
| One API call, server-side, p50 / p95 | **2,046 ms / 4,788 ms** (1,503 calls) | **454 ms / 529 ms** (first 138 calls after the change) |
| `/me` per page | 2 (3 on a ticket) | 1, memoised per request with React `cache()` |
| Waterfalls | site card, visit, ticket: one read, then the rest | one round trip per screen |
| First paint | after every read finished | a streamed shell (`loading.tsx`), then the data |

Server time per screen, reconstructed from the owner's own session on
2026-09-22 (the API log carries every call's duration), against the same
screens measured from a laptop in Israel on 2026-09-23 after the region change,
the `/me` memo, the waterfall removal and streaming (release `4986680`):

| Screen | 22.09, server time | 23.09, appears (cold / warm) | 23.09, clickable (cold / warm) |
|---|---|---|---|
| Sign-in → first screen | ≈ 8 s | — | 2.0 s |
| Dashboard | 6.2 s | 0.64 s / 0.64 s | 1.11 s / 1.17 s |
| Tickets list | 4.2–6.0 s | 0.69 s / 1.63 s | 0.74 s / 1.67 s |
| Ticket | 4.8 s | 0.95 s / 0.67 s | 1.38 s / 1.30 s |
| Visits board | ≈ 4 s | 0.85 s / 0.74 s | 1.21 s / 1.14 s |
| Visit | ≈ 6.5 s | 0.72 s / 0.61 s | 1.10 s / 0.93 s |
| Customers and sites | — | 0.71 s / 0.63 s | 1.08 s / 1.10 s |
| Site card | 6.8–9.9 s | 0.67 s / 0.61 s | 1.06 s / 1.44 s |
| CRM | 4.5–10.8 s | — / 0.62 s | 0.94 s / 2.04 s |
| Finance dashboard | ≈ 4.5 s | 0.67 s / 0.76 s | 1.21 s / 1.18 s |
| Sign-in page, not signed in | 0.4–0.5 s | — | 0.20 s |

The two columns are not the same quantity — server time on the left, the
browser's clock on the right — and the right-hand one includes the network from
Israel and the browser's own work; it is the larger of the two and still five
to ten times smaller. `x-region` pinning of the function was considered and is
not used: with the server in Frankfurt the function already runs in
`eu-central-1` on its own, and a pinned region is not re-routed during a
regional outage (Supabase's own caution). What remains is the deliberate cost
of verifying every token with Supabase Auth (§2), now a local round trip.

The budgets below stand, and what is enforced in the suite is the structural
work behind them — which is the part that quietly stops being true.

`tests/integration/performance-budgets.test.ts` holds that enforcement:

- every list that grows with the business is behind a cursor with a ceiling;
- the indexes the hot queries depend on still exist, each case naming the query
  that needs it;
- the page ceiling stays under PostgREST's own, so a page is never silently
  truncated into looking like the end of a list.

---

## 2. API latency

Server time, excluding the network, at the volumes in §6.

| Class | Target (p95) | Examples |
|---|---|---|
| Single-record read | 150 ms | `GET /tickets/:id`, `GET /me`, `GET /sos/:id` |
| Paginated list | 300 ms | `GET /visits`, `GET /tickets`, `GET /sites/:id/charges` |
| Search | 500 ms | `GET /search` |
| Ordinary write | 400 ms | Creating a ticket, changing a status, an approval |
| Aggregate read | 800 ms | `GET /financial-dashboard`, `GET /expenses/totals` |
| Batch job | 30 s | A billing run, six months of visit generation |

Two structural facts sit behind these:

- **Every request verifies its token with Supabase Auth** rather than decoding
  it locally. That is a deliberate trade — it is what makes a revoked account
  fail on its *next* request — and it puts a network round trip in front of
  every single call. If p95 read latency is disappointing on Staging, this is
  the first place to look, and the fix is a caching decision with a security
  cost, not a tuning knob.
- **Edge Functions are cold sometimes.** A first request after idle pays
  start-up. Budgets are p95 on a warm function; a p99 that looks alarming is
  usually this.
- **The database has 60 connections, and the function used to spend them
  directly.** Each isolate held its own small pool against `db.<ref>`; enough
  isolates at once — a deploy's E2E run, a local run beside it, the five-minute
  jobs and a person on the screens — met the ceiling, and Postgres answered
  "remaining connection slots are reserved for roles with the SUPERUSER
  attribute". On 2026-09-23 that was some four hundred 500s between 14:45 and
  19:00 Israel time, two of them the E2E failures of that afternoon (a
  customer shown the staff dashboard as "unidentified", a ticket list that
  never rendered). Since that night the function reaches Postgres through
  Supavisor in transaction mode when the deployment names the pooler host
  (`ARGAMAN_DB_POOLER_HOST`, `OPERATIONS.md` §1), so an isolate's connections
  cost the database nothing; and the web's identity read tries once more
  before it calls anyone unidentified (`apps/admin-web/src/lib/actor.ts`).

---

## 3. Payload sizes

| Thing | Budget | Enforced by |
|---|---|---|
| Default page | 50 records | `DEFAULT_PAGE_SIZE` |
| Maximum page | 200 records | `MAX_PAGE_SIZE`, under PostgREST's `max_rows = 200` |
| Any list response | under 512 KB | Implied by the ceiling; no record is large |
| Upload | 15 MB | `MAX_UPLOAD_BYTES`, and again at the bucket |
| Photograph after resizing | under 500 KB | Long edge 1600 px, JPEG quality 0.7, on the device before upload |

The photograph budget is the one that matters most in the field. A modern phone
camera produces files too large to send from a basement kitchen, so the
field surface shrinks before it uploads and never sends the original.

### Three lists that return everything, deliberately

`GET /checklist-templates` and `GET /expense-categories` return whole tables.
Both are closed vocabularies maintained by hand, neither is tenant-scoped, and
neither grows with traffic. They are recorded as reviewed exemptions in the
performance test rather than capped, because a cap would make the last template
silently invisible — worse than a slow response.

`GET /device-tokens` is the third, and the safest of them: it returns the
handsets one person is signed in on, scoped to the caller, so it is bounded by
how many phones somebody carries and cannot grow with the business at all.

**The sign that this needs revisiting** is a row count: above roughly 200 rows
in either of the first two, paginate them.

### The CRM lists, which are paginated

`GET /leads` is cursor-paginated like every other list that grows with use, and
`GET /crm/dashboard` answers with one object of counts rather than a list — its
size is the number of pipeline stages, fixed by the state machine. The lead
search is the same substring match as the global one, over five columns, with
the same reasoning behind it.

---

## 4. Search

Matching is a case-insensitive substring against `lower(name)`, with an
expression index to match. Not stemmed, not fuzzy, not full-text.

That is a deliberate choice for one company's customer list: an exact substring
is predictable, and predictability matters more than cleverness when somebody is
looking for a specific branch. It is also why search is the one **read** with a
rate limit — a script walking the alphabet through it is the cheapest way to
enumerate a customer list.

**When to revisit:** above roughly 5,000 sites, or when a search regularly takes
over 500 ms. The answer then is PostgreSQL full-text search or a trigram index,
both of which change relevance ordering and therefore need a decision about what
"best match" means.

---

## 5. Offline sync and the notification worker

| Thing | Budget | Where it is set |
|---|---|---|
| Offline cache window | today plus 2 days | `OFFLINE_ROLLING_WINDOW_DAYS` |
| Cache purge | 48 hours after a synced day | `OFFLINE_CACHE_PURGE_AFTER_HOURS` |
| Full inbound sync | under 10 s on a working connection | Bounded by the window above |
| Outbound queue drain | under 5 s for a shift's changes | FIFO per entity |
| Photograph upload | its own queue, never blocking a status change | `OFFLINE_SYNC_SPEC.md` section 6 |
| Notification batch | 50 deliveries per run | `DEFAULT_BATCH_SIZE` |
| One send | 10 s timeout | `SEND_TIMEOUT_MS` |
| Worst-case run | ~2 minutes if every send times out | 50 × 10 s, less the channel cutoff |
| Delivery lease | 300 s | `DELIVERY_LEASE_SECONDS` |

The batch size and the schedule are related: at 50 per run every 5 minutes, the
worker sustains about 600 deliveries an hour. Above that, the queue grows and the
first symptom is notifications arriving late rather than a failure. Raise the
batch or shorten the interval; both are one number.

---

## 6. The volumes these assume

Stated so a budget can be read against something. From the shape of the business
rather than from a measurement:

| | Expected | Comfortable ceiling |
|---|---|---|
| Customers | tens | 1,000 |
| Sites | low hundreds | 5,000 |
| Visits per year | ~50 per weekly site | 250,000 rows before partitioning is a question |
| Tickets per year | a few per site per month | 100,000 |
| Concurrent users | under 20 | 100 |
| Technicians in the field at once | under 10 | 50 |

At the expected volumes nothing in this system is under pressure. The budgets
matter at the ceiling, and the ceiling is years away.

---

## 7. Mobile

| Thing | Target | Note |
|---|---|---|
| Cold start to the day view | under 3 s | Restoring the session from the keychain, then one API call |
| Warm start | under 1 s | Session already in memory |
| Screen transition | under 200 ms | Every screen is a read; none computes |
| Offline start | under 2 s | The encrypted cache, no network at all |

**Not measured, and not measurable here.** The mobile app has not run on a handset or a
simulator: Expo needs one and none was available. These are the first numbers to
take on a real device, and the honest position until then is that they are
untested.

### The phone's lists page through their endpoints

Until 2026-09-23 every list on the phone read one page from its
cursor-paginated endpoint and stopped: tickets, expenses and a site's charges
at 50 rows, SOS, quotes and approvals at 100, sites at 200, each with a note
that there were more. A list cut short with a caption. The budget test proved
the *API* bounded every list and never looked at a client that stopped at
page one.

Fixed the same night, on the owner's instruction. `usePagedList`
(`packages/mobile-core/src/paging.ts`) reads a page and, on request, the
next, accumulating under one scroll — the phone's form of the web's "next
page" link — and every list on the owner's, the customer's and the field
surface reads through it. `tests/integration/performance-budgets.test.ts` now
derives the paginated client functions from the api-client's own source and
refuses any phone file that calls one without the hook, unless the file is
listed with the reason one page is the whole answer (a picker over a
customer's own sites; the home screen's first rows under a tile that opens
the full list; visits, which are bounded by a date window and answer no
cursor). "The user will not have that many" is not an accepted reason.

What is still one page, by stated design: the site pickers (`useSites`, the
customer forms) read the server's ceiling of 200; a business past 200 sites
needs a searching picker, and the sign will be the picker's own "showing N of
M" line.

---

## 8. What is deliberately not optimised

- **No caching layer.** No Redis, no memoisation, no CDN in front of the API.
  At these volumes it would be complexity with no reader, and every cache is a
  new way for a permission change to take effect late.
- **No read replicas.** One database, one connection pool of four per function
  instance.
- **No denormalisation.** The balance is computed from charges and credit notes
  on every read rather than stored. A stored balance is a number that can
  disagree with the rows behind it, and that is worse than a slower query.
- **No aggressive index coverage.** Every index in the schema exists because a
  named query needs it. An index nobody uses is a write cost paid forever.

---

## 9. Measured at the comfortable ceiling (2026-09-27)

`tests/integration/load-scaled.test.ts`, run on a laptop against the embedded
PostgreSQL 17 with every migration applied, through the real router — no
network, no token check, so the numbers compare runs with each other rather
than predict Staging. It is kept out of the normal suite:

```
ARGAMAN_LOAD_TEST=1 npx vitest run --project integration tests/integration/load-scaled.test.ts
```

**The data** (`tests/helpers/scaled-dataset.ts`, `generate_series`, 45 s):
2,000 customers, 5,000 sites, 100,000 visits, 20,000 tickets, 3,000 SOS
calls, 20,236 charges, 50,000 audit rows, 5,000 in-app notifications,
10,000 expenses, 5,000 leads, 3,000 quotes. Names are Hebrew and repeat, and
every time-ordered row shares its timestamp (with microseconds) with two
others, the way a bulk insert does.

**p50 / p95 over 30 calls, owner_admin**, before and after migration
`20260927460200_list_order_indexes.sql`:

| Endpoint | Before p50 / p95 ms | After p50 / p95 ms | Budget p95 (§2) | Queries per request (page 10 / 200) |
|---|---|---|---|---|
| `GET /sites`, first page | 4.3 / 5.3 | 5.6 / 8.4 | 300 | 2 / 2 |
| `GET /customers`, first page | 4.1 / 5.4 | 6.8 / 8.5 | 300 | 2 / 2 |
| `GET /visits`, one week | 4.7 / 6.0 | 6.1 / 7.5 | 300 | 2 / 2 |
| `GET /tickets`, first page | **372.4 / 463.7** | 7.4 / 10.5 | 300 | 3 / 3 |
| `GET /sos?open_only=true` | 34.3 / 42.5 | 31.6 / 46.0 | 300 | 3 / 3 |
| `GET /sites/:id/charges` | 11.3 / 16.8 | 8.4 / 10.3 | 300 | 6 / 6 |
| `GET /financial-dashboard` | 263.2 / 329.1 | 303.3 / 332.9 | 800 | 8 |
| `GET /business-summary` | **1,352.4 / 1,576.2** | 267.0 / 359.6 | 800 | 13 |
| `GET /search` | 54.0 / 61.3 | 23.1 / 25.8 | 500 | 7 |
| `GET /audit-log`, first page | 85.1 / 105.2 | 4.2 / 5.5 | 300 | 3 / 3 |
| `GET /notifications`, first page | 10.1 / 12.8 | 8.1 / 10.2 | 300 | 4 / 4 |
| `GET /expenses`, first page | 81.8 / 101.1 | 8.7 / 12.2 | 300 | 3 / 3 |
| `GET /expenses/totals` | 18.4 / 25.2 | 18.0 / 20.3 | 800 | 2 |
| `GET /leads`, first page | 6.8 / 9.1 | 5.6 / 6.5 | 300 | 3 / 3 |
| `GET /crm/dashboard` | 10.1 / 12.0 | 11.5 / 13.5 | 800 | 3 |
| `GET /quotes`, first page | 11.8 / 14.2 | 14.5 / 17.5 | 300 | 3 / 3 |
| `GET /health/deep` (the report alone) | — | 6.8 / 8.0 | — | 5 |

**No N+1.** Every list makes the same number of queries at a page of 10 as
at 200; the test fails if one does not.

**What the plans showed, and what changed.** The file EXPLAINs the slowest
query of each request as the handler ran it (the full plans are written to
`test-reports/load-scaled.md`).

- `/tickets` read all 20,000 tickets, hashed all 100,000 visits for its left
  join and ran the three tier sub-selects 60,000 times, all before the sort
  and the limit. With an index in the list's own order it walks the index
  backwards and stops at the page: an *Index Scan Backward* on `tickets`.
- `/audit-log` and `/expenses` sorted their whole table per page; the same
  kind of index turned both into a backward index scan.
- `/business-summary` summed each overdue customer's unpaid charges through
  `sites.customer_id`, whose only index is partial on live sites — the sum
  deliberately includes deleted sites, so every customer scanned all 5,000
  sites (2,000 × 5,000). A full index on `sites (customer_id)` fixed it.
- The inbox gained `(recipient, created_at, id)` indexes for in-app rows. At
  5,000 rows for one recipient the planner still prefers the table; they are
  for the table as it grows (a row per recipient per channel per event).

**Every list walked to its end** at the page ceiling of 200, after the fixes:
sites 5,000 rows in 26 pages (149 ms), customers 2,000 in 11 (70 ms), tickets
20,000 in 101 (1.3 s; 19.5 s before the index), SOS 3,000 in 16 (444 ms),
audit log 50,000 in 251 (2.0 s; 13.0 s before), notifications 5,000 in 26,
expenses 10,000 in 51, leads 5,000 in 26, quotes 3,000 in 16, a month of
visits 5,766 in 29 — every row once, none missing.

**The pagination defect this found** (fixed the same day, `pagination.ts`).
Nine newest-first lists — tickets, SOS, a site's charges, the audit log,
notifications, expenses, leads, quotes, overages — paged on the last row's
instant alone, read through a JavaScript Date. Every row sharing that instant,
and every row in the same millisecond, was skipped: walked seven at a time,
tickets returned 94 of 120, SOS 48 of 60, the audit log 94 of 120. Staging
already held such ties on 2026-09-27 (the audit log seven instants shared by
19 rows, expenses one shared by five). The cursor is now the instant at full
precision and the id. `/visits` had no cursor at all: a window of more than
200 was cut off with `next_cursor: null`; it now pages. The small-scale walk
of every list runs in the normal suite (`pagination-walk.test.ts`).

**Still open, and why.**

- `/financial-dashboard` (≈300 ms) and `/sos` (≈30 ms) read their tables
  whole; both are inside budget at the ceiling, and both aggregate or filter
  on status sets an index would not narrow much. The sign to revisit is the
  dashboard passing 800 ms.
- The web visits board and the phone's visit lists read one page of 200 and
  do not yet follow the new `next_cursor` (`apps/admin-web/src/app/(app)/scheduling/page.tsx`,
  `apps/mobile-app/app/staff/visits/index.tsx`); past 200 visits in the
  chosen window they show the first 200.
- `/surcharge-applications`, `/expenses/imports`, `/lead-imports` and
  `/offline-reconciliation` still page on the instant alone; their rows are
  rarely written in bulk, and they move to `nextInstantCursor` the next time
  each is touched.
