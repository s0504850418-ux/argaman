-- ARGAMAN — per-actor request counters for the sensitive endpoints.
--
-- PRE_IMPLEMENTATION_CHECKLIST.md section 8 makes Supabase Auth's own limits
-- the baseline for login, password reset and OTP, and asks for "additional
-- per-IP/per-user throttling implemented inside Edge Functions for sensitive
-- custom endpoints ... to blunt abuse/duplicate-spam beyond what idempotency
-- alone prevents". This table is where that throttling keeps its state.
--
-- In the database rather than in memory, and that is the whole point. Edge
-- Functions are short-lived and many run at once, so a counter held in an
-- instance's memory limits one instance for as long as it happens to live —
-- which is indistinguishable from no limit at all under the load a limit
-- exists for. One row per bucket per subject per window, incremented
-- atomically, is a limit that actually holds.
--
-- Fixed windows rather than a sliding log. A sliding window needs a row per
-- request; a fixed window needs one row per window and answers the only
-- question being asked — has this actor done too much of this lately. The cost
-- is that an actor may spend a full window's allowance at the end of one window
-- and again at the start of the next. For the limits here, which are set to
-- blunt automation rather than to meter a paid API, that is acceptable and is
-- written down rather than discovered.

create table public.rate_limit_counters (
  /* The limited operation, e.g. `sos.create`. Named rather than a route path
     so two routes may deliberately share one allowance. */
  bucket text not null,
  /* Who is being limited: the actor's own id. Never a customer's name or
     e-mail — this table is operational and must carry no personal data. */
  subject text not null,
  /* Start of the fixed window, truncated by the service layer. */
  window_start timestamptz not null,
  request_count integer not null default 0,
  constraint rate_limit_counters_pk primary key (bucket, subject, window_start),
  constraint rate_limit_counters_count_positive check (request_count >= 0)
);

comment on table public.rate_limit_counters is
  'Fixed-window request counters for the sensitive endpoints (PRE_IMPLEMENTATION_CHECKLIST.md §8). Operational only: no personal data, no business meaning.';

-- Pruning reads by age, and only by age.
create index rate_limit_counters_window_idx on public.rate_limit_counters (window_start);

/*
 * Server-side machinery, like business_events and idempotency_keys: RLS on,
 * no policy, and no grant to `authenticated`. Nothing but the service role can
 * read or write it, so a client cannot inspect its own remaining allowance and
 * cannot manufacture room by deleting a row.
 *
 * Enabled explicitly because the loop that turned RLS on for every table ran
 * in the initial policy migration and does not see tables added later.
 */
alter table public.rate_limit_counters enable row level security;
revoke all on public.rate_limit_counters from anon, authenticated;
