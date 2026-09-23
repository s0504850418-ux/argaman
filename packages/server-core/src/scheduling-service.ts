import {
  generateVisits,
  generationWindow,
  isRewritableByPlanChange,
} from '@argaman/business-rules';
import type { RecurringPattern } from '@argaman/business-rules';
import type { IsoDate, RequestContext, SiteId } from '@argaman/shared-types';
import { asBranded } from '@argaman/shared-types';

import { AUDIT_ACTIONS, writeAuditEntry } from './audit.ts';
import type { Database, SqlExecutor } from './database.ts';

/**
 * Turning a plan's recurring pattern into rows in `visits`.
 *
 * Doc 2 section 11 requires every scheduled job to be safe to run twice, and
 * this one is the reason: it runs on a rolling schedule, on every plan change,
 * on every freeze, and by hand when the office wants to see the effect of
 * something. Two properties make that safe, and both live in the pure
 * generator rather than here:
 *
 *   * deterministic — every cadence is counted from the pattern's anchor, so
 *     the same pattern always produces the same dates;
 *   * idempotent — the generator is told which dates already exist and returns
 *     only what is missing.
 *
 * What this file adds is the part that touches the database: reading what is
 * already there, writing what is not, and — on a plan change — withdrawing the
 * future visits that belonged to the version being replaced.
 */

export interface PatternRow {
  id: string;
  site_plan_id: string;
  frequency: string;
  day_of_week: number;
  start_time_local: string;
  duration_minutes: number;
  anchor_date: IsoDate;
  interval_days: number | null;
  active: boolean;
}

function toPattern(row: PatternRow): RecurringPattern {
  return {
    frequency: row.frequency as RecurringPattern['frequency'],
    dayOfWeek: row.day_of_week,
    anchorDate: row.anchor_date,
    intervalDays: row.interval_days,
    startTimeLocal: row.start_time_local,
    durationMinutes: row.duration_minutes,
    active: row.active,
  };
}

export interface GenerationOutcome {
  siteId: string;
  sitePlanId: string;
  created: number;
  /** Dates already on the schedule, which the generator left alone. */
  skipped: number;
}

/**
 * Fills the rolling window for one plan version.
 *
 * The window starts today, not at the plan's start date: a plan that began
 * last year should not regenerate a year of history, and a plan starting next
 * month simply produces nothing until the window reaches it.
 */
export async function generateVisitsForPlan(
  sql: SqlExecutor,
  input: { sitePlanId: string; siteId: string; now: Date; from?: IsoDate },
): Promise<GenerationOutcome> {
  const window = generationWindow(input.now);
  const from = input.from ?? window.from;

  const patterns = await sql.query<PatternRow>(
    `select id, site_plan_id, frequency::text as frequency, day_of_week, start_time_local,
            duration_minutes, anchor_date, interval_days, active
       from public.recurring_visit_patterns
      where site_plan_id = $1 and deleted_at is null and active`,
    [input.sitePlanId],
  );

  // Existing dates are read across the whole site, not just this plan version.
  // A visit already on the calendar is a commitment to the customer whichever
  // version produced it, so the generator must not schedule a second one that
  // day.
  const existing = await sql.query<{ scheduled_date: IsoDate }>(
    `select scheduled_date
       from public.visits
      where site_id = $1
        and deleted_at is null
        and status <> 'cancelled'
        and scheduled_date >= $2::date
        and scheduled_date <= $3::date`,
    [input.siteId, from, window.to],
  );

  const existingDates = existing.map((row) => row.scheduled_date);
  let created = 0;

  for (const row of patterns) {
    const wanted = generateVisits({
      pattern: toPattern(row),
      from,
      to: window.to,
      existingDates,
    });

    for (const visit of wanted) {
      await sql.query(
        `insert into public.visits
           (site_id, site_plan_id, generated_from_pattern_id, scheduled_date,
            scheduled_start_time, planned_duration_minutes)
         values ($1, $2, $3, $4::date, $5::time, $6)`,
        [
          input.siteId,
          input.sitePlanId,
          row.id,
          visit.scheduledDate,
          visit.scheduledStartTime,
          visit.plannedDurationMinutes,
        ],
      );
      created += 1;
      // Two patterns on one plan must not both claim the same day.
      existingDates.push(visit.scheduledDate);
    }
  }

  return {
    siteId: input.siteId,
    sitePlanId: input.sitePlanId,
    created,
    skipped: existing.length,
  };
}

/**
 * Withdraws the future visits a superseded plan version had generated.
 *
 * Only scheduled visits strictly in the future, which is
 * `isRewritableByPlanChange` in the shared rules: a completed visit is
 * history, one in progress is somebody's afternoon, and today's is already
 * being travelled to. Cancelled rather than deleted, so the record of what was
 * once promised survives.
 */
export async function withdrawFutureVisits(
  sql: SqlExecutor,
  context: RequestContext,
  input: { siteId: string; fromDate: IsoDate; reason: string },
): Promise<number> {
  const candidates = await sql.query<{ id: string; status: string; scheduled_date: IsoDate }>(
    `select id, status::text as status, scheduled_date
       from public.visits
      where site_id = $1
        and deleted_at is null
        and scheduled_date >= $2::date`,
    [input.siteId, input.fromDate],
  );

  const rewritable = candidates.filter((visit) =>
    isRewritableByPlanChange({
      status: visit.status,
      scheduledDate: visit.scheduled_date,
      now: context.now,
    }),
  );

  if (rewritable.length === 0) return 0;

  await sql.query(
    `update public.visits
        set status = 'cancelled',
            cancelled_at = now(),
            cancelled_reason = $2
      where id = any($1::uuid[])`,
    [rewritable.map((visit) => visit.id), input.reason],
  );

  await writeAuditEntry(sql, context, {
    action: AUDIT_ACTIONS.VISIT_CANCELLED,
    entityType: 'visits',
    entityId: input.siteId,
    siteId: asBranded<SiteId>(input.siteId),
    previousValue: { visit_ids: rewritable.map((visit) => visit.id) },
    newValue: { status: 'cancelled', reason: input.reason },
  });

  return rewritable.length;
}

export interface RollOutcome extends Record<string, unknown> {
  from: IsoDate;
  to: IsoDate;
  sites: number;
  visits_created: number;
  per_site: GenerationOutcome[];
}

/**
 * Moves the six-month window along for every active site, or for one.
 *
 * Two callers: `POST /scheduling/generate`, when the office wants to see the
 * effect of something now, and the daily maintenance job, which is what keeps
 * the calendar reaching six months out however long ago a site joined
 * (`VISIT_GENERATION_HORIZON_MONTHS`, Doc 2 section 11 "rolling";
 * `DECISIONS.md` section 24 for the owner's decision to run it daily).
 *
 * The plan version in force today, per site. A version that starts next
 * month generates nothing yet — its visits are written when it takes effect,
 * by the plan-change transaction — and a closed version generates nothing at
 * all. Selecting on the date rather than on `valid_to is null` keeps a plan
 * scheduled to begin later from quietly filling the calendar now.
 */
export async function rollVisitWindow(
  database: Database,
  input: { now: Date; siteId?: string | null },
): Promise<RollOutcome> {
  const window = generationWindow(input.now);

  const plans = await database.query<{ id: string; site_id: string }>(
    `select p.id, p.site_id
       from public.site_plans p
       join public.sites s on s.id = p.site_id
      where s.deleted_at is null
        and s.status = 'active'
        and p.valid_from <= $1::date
        and (p.valid_to is null or p.valid_to > $1::date)
        and ($2::uuid is null or p.site_id = $2::uuid)
      order by p.site_id`,
    [window.from, input.siteId ?? null],
  );

  const outcomes: GenerationOutcome[] = [];

  // One transaction per site rather than one for everything: a pattern that
  // fails for one site should not roll back the schedule of every other.
  for (const plan of plans) {
    const outcome = await database.transaction((tx) =>
      generateVisitsForPlan(tx, { sitePlanId: plan.id, siteId: plan.site_id, now: input.now }),
    );
    outcomes.push(outcome);
  }

  return {
    from: window.from,
    to: window.to,
    sites: outcomes.length,
    visits_created: outcomes.reduce((total, outcome) => total + outcome.created, 0),
    per_site: outcomes,
  };
}
