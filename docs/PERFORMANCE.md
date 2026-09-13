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

Nothing in this repository measures latency. A number asserted on a laptop
measures the laptop, and there is no Staging environment to measure instead. So
the budgets below are **to be confirmed against Staging**, and what is enforced
today is the structural work behind them — which is the part that quietly stops
being true.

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
