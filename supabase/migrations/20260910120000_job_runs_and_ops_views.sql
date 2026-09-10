-- ARGAMAN — making a failed background job visible without waiting to be told.
--
-- Doc 2 section 19.12 asks that failures reach the team rather than only the
-- caller, and section 11 makes every critical job idempotent so it can be run
-- again. Both assume somebody knows a run happened and how it ended. Nothing in
-- the schema recorded that: the notification dispatcher logged a summary line
-- to stdout, which is visible while a person is looking at the logs and
-- invisible the next morning.
--
-- Two additions, both operational and neither business data:
--
--   * `job_runs` — one row per invocation of a scheduled job, with how it
--     ended. A history, so "did the dispatcher stop running on Tuesday" is a
--     query rather than an archaeology exercise through log retention.
--   * two `ops_` views — the two questions an operator actually asks, written
--     down so they are not reconstructed by hand under pressure.
--
-- No API endpoint and no permission-matrix row. PERMISSION_MATRIX.md governs
-- business resources, and a job history is not one; inventing a resource and a
-- role for it would be adding to a frozen document. These are read through the
-- Supabase dashboard or a monitoring query, both of which authenticate as the
-- service role — see docs/OPERATIONS.md.

create table public.job_runs (
  id uuid primary key default gen_random_uuid(),
  /* The scheduled job, e.g. `notifications.dispatch`. */
  job_name text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null,
  /* The run's own summary: counts, never a message body or a recipient. */
  detail jsonb not null default '{}'::jsonb,
  /* One short line, already redacted by the service layer. */
  failure_reason text,
  constraint job_runs_status_known check (status in ('running', 'succeeded', 'failed')),
  constraint job_runs_finished_after_started check (finished_at is null or finished_at >= started_at),
  constraint job_runs_failure_reason_only_when_failed
    check (failure_reason is null or status = 'failed')
);

comment on table public.job_runs is
  'One row per scheduled job invocation, with how it ended. Operational history for Doc 2 §19.12; carries no business data.';

-- The two access patterns: the latest run of a named job, and recent failures.
create index job_runs_name_started_idx on public.job_runs (job_name, started_at desc);
create index job_runs_failures_idx on public.job_runs (started_at desc) where status = 'failed';

-- Server-side machinery: RLS on, no policy, no grant. Only the service role.
alter table public.job_runs enable row level security;
revoke all on public.job_runs from anon, authenticated;

-- ---------------------------------------------------------------------------
-- The two questions an operator asks
-- ---------------------------------------------------------------------------

/*
 * Runs that failed or never finished.
 *
 * `finished_at is null` on an old row matters as much as an explicit failure:
 * it is a job that started and never reported back, which is what a crash
 * looks like from the outside. The view leaves the age threshold to the
 * caller rather than freezing an opinion about how long is too long.
 */
create view public.ops_failed_job_runs as
  select id, job_name, started_at, finished_at, status, failure_reason, detail
    from public.job_runs
   where status = 'failed'
      or (status = 'running' and finished_at is null)
   order by started_at desc;

comment on view public.ops_failed_job_runs is
  'Scheduled job runs that failed, or that started and never reported back.';

/*
 * Messages that will never arrive.
 *
 * A delivery whose attempts are spent keeps its `failed` status and loses its
 * retry time, so this is the dead-letter queue expressed as a query. The
 * recipient is identified by id alone: this view exists for an operator
 * checking whether the notification pipeline is healthy, and a name or a
 * telephone number would make an operational query a personal-data one.
 */
create view public.ops_undeliverable_notifications as
  select d.id,
         d.channel,
         d.recipient_type,
         d.recipient_employee_id,
         d.recipient_customer_user_id,
         d.retry_count,
         d.failure_reason,
         d.created_at,
         e.event_type,
         e.related_entity_type,
         e.related_entity_id
    from public.notification_deliveries d
    join public.business_events e on e.id = d.business_event_id
   where d.status = 'failed'
     and d.next_retry_at is null
   order by d.created_at desc;

comment on view public.ops_undeliverable_notifications is
  'Deliveries whose retries are spent and which nobody will attempt again (Doc 2 §19.12).';

revoke all on public.ops_failed_job_runs from anon, authenticated;
revoke all on public.ops_undeliverable_notifications from anon, authenticated;
