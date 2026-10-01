import { IDEMPOTENCY_RETENTION_HOURS } from '@argaman/shared-types';

import type { Database, SqlExecutor } from './database.ts';
import { redact } from './http.ts';
import { pruneRateLimits } from './rate-limit.ts';

/**
 * Recording that a scheduled job ran, and how it ended.
 *
 * Doc 2 section 19.12 asks that failures reach the team. A line on stdout does
 * that only while somebody is watching stdout, and the question an operator
 * actually has the next morning — did the dispatcher run at all last night —
 * cannot be answered by an absence of log lines, because an absence is also
 * what a working quiet night looks like.
 *
 * So each run writes a row before it starts and updates it when it ends. A
 * crash leaves the row `running` with no finish time, which is exactly the
 * signal that a job died: `ops_failed_job_runs` treats it as a failure.
 *
 * The detail is counts, never content. A summary is operational data and must
 * stay that way — no message bodies, no recipients, no personal data.
 */

export const JOB_NAMES = {
  NOTIFICATION_DISPATCH: 'notifications.dispatch',
  MAINTENANCE: 'maintenance.prune',
  /** Runs before every dispatch: STATE_MACHINES.md section 3, DECISIONS.md section 25. */
  SOS_REMINDERS: 'sos.reminders',
  /** Runs with the daily maintenance: the six-month window, DECISIONS.md section 24. */
  VISIT_ROLL: 'visits.roll',
  /** The automatic monthly billing run: 06:00 Jerusalem on the first (owner approval 2026-10-01, finding 3א). */
  BILLING_MONTHLY: 'billing.monthly',
} as const;

export type JobName = (typeof JOB_NAMES)[keyof typeof JOB_NAMES];

export interface JobOutcome<T> {
  /** The row id, so a caller can correlate a log line with the history. */
  runId: string;
  status: 'succeeded' | 'failed';
  result: T | null;
  failureReason: string | null;
}

/** One short line fit to store, with anything credential-shaped stripped. */
function describeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return JSON.stringify(redact({ message })).slice(0, 500);
}

/**
 * Runs `work`, recording the attempt whatever happens to it.
 *
 * The failure is re-recorded and then rethrown rather than swallowed: the
 * caller still has to decide what status to answer with, and a job that failed
 * silently because its bookkeeping succeeded would be worse than one that
 * never recorded anything.
 */
export async function withJobRun<T extends Record<string, unknown>>(
  database: Database,
  input: { jobName: JobName; now?: Date },
  work: () => Promise<T>,
): Promise<JobOutcome<T>> {
  const startedAt = input.now ?? new Date();

  const started = await database.query<{ id: string }>(
    `insert into public.job_runs (job_name, started_at, status)
     values ($1, $2::timestamptz, 'running')
     returning id`,
    [input.jobName, startedAt.toISOString()],
  );
  const runId = started[0]?.id ?? '';

  try {
    const result = await work();

    await database.query(
      `update public.job_runs
          set status = 'succeeded', finished_at = now(), detail = $2::jsonb
        where id = $1`,
      [runId, JSON.stringify(result)],
    );

    return { runId, status: 'succeeded', result, failureReason: null };
  } catch (error) {
    const failureReason = describeFailure(error);

    await database.query(
      `update public.job_runs
          set status = 'failed', finished_at = now(), failure_reason = $2
        where id = $1`,
      [runId, failureReason],
    );

    return { runId, status: 'failed', result: null, failureReason };
  }
}

export interface MaintenanceSummary extends Record<string, unknown> {
  idempotency_keys_removed: number;
  rate_limit_windows_removed: number;
}

/**
 * The rows nothing will ever read again.
 *
 * Both tables are append-mostly and neither is pruned by the request path on
 * purpose: a delete on every request would put a second write in front of the
 * busiest endpoints in the system. Idempotency keys stop being consulted at
 * their expiry, and a rate-limit window stops being consulted the moment it
 * closes, so both are removed here on a schedule.
 *
 * Rate-limit windows are kept for a day rather than deleted the moment they
 * close. Nothing reads them, but a day of history is what makes "who tripped
 * the limit, and when" answerable after the fact.
 */
export async function runMaintenance(
  sql: SqlExecutor,
  options: { now?: Date } = {},
): Promise<MaintenanceSummary> {
  const now = options.now ?? new Date();

  const keys = await sql.query<{ id: string }>(
    `delete from public.idempotency_keys where expires_at < $1::timestamptz returning id`,
    [now.toISOString()],
  );

  const windowsRemoved = await pruneRateLimits(sql, {
    olderThan: new Date(now.getTime() - RATE_LIMIT_HISTORY_HOURS * 3_600_000),
  });

  return {
    idempotency_keys_removed: keys.length,
    rate_limit_windows_removed: windowsRemoved,
  };
}

/**
 * How long a closed rate-limit window is kept.
 *
 * Matched to the idempotency retention so the two operational tables age out
 * together and there is one number to reason about rather than two.
 */
const RATE_LIMIT_HISTORY_HOURS = IDEMPOTENCY_RETENTION_HOURS;
