import type { NotificationChannel } from '@argaman/shared-types';

import type { Database } from './database.ts';
import { JOB_NAMES } from './job-runs.ts';
import type { JobName } from './job-runs.ts';
import { NoRegisteredDeviceError } from './notification-service.ts';

/**
 * The deep health check: is the system doing its work, not only answering.
 *
 * `GET /health` says the function is up and touches nothing; `GET /ready`
 * says the database answers. Neither notices the outage that has no symptom
 * but an absence — the dispatcher that stopped running on Tuesday, the push
 * provider that has refused every message since noon — which is the failure
 * `docs/OPERATIONS.md` section 4.3 calls the largest remaining operational
 * gap. This report is what a monitor polls to notice it.
 *
 * What it answers, and nothing more:
 *
 *   * the database is reachable, and how long a trivial query took;
 *   * the newest migration the platform recorded (null where nothing records
 *     them, as in the integration suite);
 *   * per scheduled job: when it last succeeded, whether that is longer ago
 *     than its schedule allows ("stale"), whether its latest run failed, and
 *     how many runs started over an hour ago and never finished;
 *   * notification deliveries that failed in the last day, those among them
 *     that will never be tried again, and pending ones older than the queue
 *     should ever hold.
 *
 * What it never carries: a recipient, a name, a message, a failure reason, a
 * key or a URL. Counts, times and job names only, so the report is safe to
 * hand to a third-party uptime monitor. Five small queries, each on an index
 * (`job_runs_name_started_idx`, and the two partial indexes of migration
 * 20260927460100 on `notification_deliveries`), so it is cheap to poll; the
 * endpoint also caches it for a short while.
 */

export interface JobExpectation {
  /** How often the schedule runs it. Informational. */
  everyMinutes: number;
  /** No success for longer than this and the job is stale. */
  staleAfterMinutes: number;
}

/**
 * The schedule in `docs/OPERATIONS.md` section 5, with room for one missed
 * beat and a slow run: the five-minute call is stale after three missed runs,
 * the daily one after a day and two hours.
 */
// The monthly billing run is deliberately absent: "no success yet" reads as
// stale below, and a monthly job would hold the deep health degraded for up
// to a month on any fresh environment. Its run reports to the owner itself,
// on success and on failure (billing-monthly-job.ts), which is the monitoring
// the owner approved for it.
export const JOB_EXPECTATIONS: Readonly<Partial<Record<JobName, JobExpectation>>> = {
  [JOB_NAMES.SOS_REMINDERS]: { everyMinutes: 5, staleAfterMinutes: 20 },
  [JOB_NAMES.NOTIFICATION_DISPATCH]: { everyMinutes: 5, staleAfterMinutes: 20 },
  [JOB_NAMES.VISIT_ROLL]: { everyMinutes: 1440, staleAfterMinutes: 1560 },
  [JOB_NAMES.MAINTENANCE]: { everyMinutes: 1440, staleAfterMinutes: 1560 },
};

/** A run still `running` after this long has died; the job never exceeds it. */
const STUCK_RUN_MINUTES = 60;
/**
 * A pending delivery older than this means the queue is not draining. The
 * worker runs every five minutes and claims fifty per channel, so a healthy
 * queue holds nothing this old.
 */
const PENDING_OVERDUE_MINUTES = 30;

export interface JobHealth {
  last_success_at: string | null;
  minutes_since_success: number | null;
  stale: boolean;
  last_run_failed: boolean;
  stuck_runs: number;
}

export interface HealthReport {
  status: 'ok' | 'degraded';
  checked_at: string;
  database: { reachable: true; latency_ms: number };
  schema: { latest_migration: string | null };
  jobs: Record<JobName, JobHealth>;
  notifications: {
    /** Attempts that failed in the last day, retries included. */
    failed_last_24h: number;
    /** Retries spent: `ops_undeliverable_notifications`, last day. */
    undeliverable_last_24h: number;
    /**
     * Of those, the ones whose recipient has no registered handset. A fact
     * about a person (somebody who never installed the app), not about the
     * system, so it is reported and does not degrade the status.
     */
    undeliverable_no_device_last_24h: number;
    /** Pending for over half an hour on a channel this deployment sends on. */
    pending_overdue: number;
    /**
     * Pending on a channel with no adapter (WhatsApp, SMS, e-mail today).
     * They wait by design until the channel is configured; informational.
     */
    pending_unconfigured: number;
  };
  /** Machine-readable reasons for `degraded`, e.g. `job_stale:visits.roll`. */
  problems: string[];
}

function minutesBetween(later: Date, earlier: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / 60_000);
}

export async function deepHealth(
  database: Database,
  options: {
    now?: Date;
    clock?: () => number;
    /** Where a delivery can go this run: the adapters, or every channel in sink mode. */
    channels?: readonly NotificationChannel[];
  } = {},
): Promise<HealthReport> {
  const now = options.now ?? new Date();
  const clock = options.clock ?? (() => Date.now());
  const channels = options.channels ?? [];

  const started = clock();
  await database.query('select 1 as ok');
  const latency = Math.round(clock() - started);

  // Supabase records applied migrations here; a plain PostgreSQL does not,
  // and a query naming a missing table fails to plan, so ask first.
  const recorded = await database.query<{ present: boolean }>(
    `select to_regclass('supabase_migrations.schema_migrations') is not null as present`,
  );
  const migrations =
    recorded[0]?.present === true
      ? await database.query<{ version: string | null }>(
          `select max(version) as version from supabase_migrations.schema_migrations`,
        )
      : [];

  const names = Object.keys(JOB_EXPECTATIONS) as JobName[];
  const runs = await database.query<{
    job_name: JobName;
    last_success_at: Date | null;
    last_status: string | null;
    stuck_runs: number;
  }>(
    `select name as job_name,
            (select max(started_at) from public.job_runs r
              where r.job_name = name and r.status = 'succeeded') as last_success_at,
            (select status from public.job_runs r
              where r.job_name = name order by started_at desc limit 1) as last_status,
            (select count(*)::int from public.job_runs r
              where r.job_name = name and r.status = 'running'
                and r.started_at < $2::timestamptz - make_interval(mins => $3)) as stuck_runs
       from unnest($1::text[]) as name`,
    [names, now.toISOString(), STUCK_RUN_MINUTES],
  );

  const deliveries = await database.query<HealthReport['notifications']>(
    `with failed as (
       select next_retry_at, failure_reason from public.notification_deliveries
        where status = 'failed' and updated_at >= $1::timestamptz - interval '24 hours'
     ),
     pending as (
       select channel, test_mode from public.notification_deliveries
        where status = 'pending' and created_at < $1::timestamptz - make_interval(mins => $2)
     )
     select
       (select count(*)::int from failed) as failed_last_24h,
       (select count(*)::int from failed where next_retry_at is null) as undeliverable_last_24h,
       (select count(*)::int from failed where next_retry_at is null and failure_reason = $4)
         as undeliverable_no_device_last_24h,
       -- A test call's delivery always has somewhere to go, the sink, so it
       -- is overdue on any channel (notification-service.ts, claimDue).
       (select count(*)::int from pending
         where channel = any($3::public.notification_channel[]) or test_mode) as pending_overdue,
       (select count(*)::int from pending
         where channel <> all($3::public.notification_channel[]) and not test_mode)
         as pending_unconfigured`,
    [now.toISOString(), PENDING_OVERDUE_MINUTES, channels, new NoRegisteredDeviceError().message],
  );

  const problems: string[] = [];
  const jobs = {} as Record<JobName, JobHealth>;
  for (const name of names) {
    const row = runs.find((candidate) => candidate.job_name === name);
    const lastSuccess = row?.last_success_at ?? null;
    const minutes = lastSuccess === null ? null : minutesBetween(now, lastSuccess);
    const stale = minutes === null || minutes > JOB_EXPECTATIONS[name]!.staleAfterMinutes;
    const lastRunFailed = row?.last_status === 'failed';
    const stuck = row?.stuck_runs ?? 0;

    if (stale) problems.push(`job_stale:${name}`);
    if (lastRunFailed) problems.push(`job_failed:${name}`);
    if (stuck > 0) problems.push(`job_stuck:${name}`);

    jobs[name] = {
      last_success_at: lastSuccess === null ? null : lastSuccess.toISOString(),
      minutes_since_success: minutes,
      stale,
      last_run_failed: lastRunFailed,
      stuck_runs: stuck,
    };
  }

  const notifications = deliveries[0] ?? {
    failed_last_24h: 0,
    undeliverable_last_24h: 0,
    undeliverable_no_device_last_24h: 0,
    pending_overdue: 0,
    pending_unconfigured: 0,
  };
  // A retry in progress is the worker doing its job; a message that will
  // never arrive for a reason other than the person having no handset, or a
  // queue that is not moving, is what somebody must see.
  if (notifications.undeliverable_last_24h > notifications.undeliverable_no_device_last_24h) {
    problems.push('notifications_undeliverable');
  }
  if (notifications.pending_overdue > 0) problems.push('notifications_backlog');

  return {
    status: problems.length === 0 ? 'ok' : 'degraded',
    checked_at: now.toISOString(),
    database: { reachable: true, latency_ms: latency },
    schema: { latest_migration: migrations[0]?.version ?? null },
    jobs,
    notifications,
    problems,
  };
}
