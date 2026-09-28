import {
  addDaysToIsoDate,
  businessDate,
  generateMonthlyVisits,
  generationWindow,
  guaranteedVisitsForMonth,
  isRewritableByPlanChange,
} from '@argaman/business-rules';
import type { RecurringPattern } from '@argaman/business-rules';
import type { IsoDate, RequestContext, SiteId } from '@argaman/shared-types';
import { asBranded } from '@argaman/shared-types';

import { AUDIT_ACTIONS, writeAuditEntry } from './audit.ts';
import type { Database, SqlExecutor } from './database.ts';
import { recordBusinessEvent } from './events.ts';
import { inEffectDuringSql } from './versions-sql.ts';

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
  /** Future generated visits withdrawn because their month was over the plan's count. */
  withdrawn: number;
}

/**
 * The plan's monthly count — the basis of the schedule (owner instruction,
 * 2026-09-24) — and the dates the version is in force, which bound what it
 * may generate: a version ending on the 1st generates nothing after it, and
 * one starting on the 1st nothing before.
 */
async function planTerms(
  sql: SqlExecutor,
  sitePlanId: string,
): Promise<{ quota: number; validFrom: IsoDate; lastDay: IsoDate | null } | null> {
  const rows = await sql.query<{
    plan_type: string;
    visits_per_month: number;
    min_visits_guaranteed: number | null;
    valid_from: IsoDate;
    valid_to: IsoDate | null;
  }>(
    `select plan_type::text as plan_type, visits_per_month, min_visits_guaranteed,
            valid_from, valid_to
       from public.site_plans where id = $1`,
    [sitePlanId],
  );
  const plan = rows[0];
  if (plan === undefined) return null;
  return {
    quota: guaranteedVisitsForMonth({
      planType: plan.plan_type,
      visitsPerMonth: plan.visits_per_month,
      minVisitsGuaranteed: plan.min_visits_guaranteed,
    }),
    validFrom: plan.valid_from,
    // valid_to is exclusive: the version ends the day before it.
    lastDay: plan.valid_to === null ? null : addDaysToIsoDate(plan.valid_to, -1),
  };
}

function laterOf(left: IsoDate, right: IsoDate): IsoDate {
  return left >= right ? left : right;
}

function earlierOf(left: IsoDate, right: IsoDate | null): IsoDate {
  return right === null || left <= right ? left : right;
}

/**
 * Withdraws the future visits that put a month over the plan's count.
 *
 * The old cadence ("every fourteen days") could put three visits in a month
 * of two. Only visits this generator made, still scheduled, strictly in the
 * future and with no ticket attached are withdrawn — the latest of the month
 * first — so nothing a person arranged or is working on is touched. Cancelled,
 * not deleted, with the reason on the visit and an audit entry by the system.
 */
async function withdrawSurplusVisits(
  sql: SqlExecutor,
  input: { siteId: string; quota: number; from: IsoDate; to: IsoDate; now: Date },
): Promise<number> {
  const today = businessDate(input.now);
  const visits = await sql.query<{
    id: string;
    scheduled_date: IsoDate;
    generated: boolean;
    status: string;
    has_ticket: boolean;
  }>(
    `select v.id, v.scheduled_date, v.generated_from_pattern_id is not null as generated,
            v.status::text as status,
            exists (select 1 from public.tickets t
                     where t.visit_id = v.id and t.deleted_at is null) as has_ticket
       from public.visits v
      where v.site_id = $1 and v.deleted_at is null and v.status <> 'cancelled'
        and v.scheduled_date >= $2::date and v.scheduled_date <= $3::date
      order by v.scheduled_date desc`,
    [input.siteId, input.from, input.to],
  );

  const byMonth = new Map<string, typeof visits>();
  for (const visit of visits) {
    const month = visit.scheduled_date.slice(0, 7);
    byMonth.set(month, [...(byMonth.get(month) ?? []), visit]);
  }

  const surplus: string[] = [];
  for (const monthVisits of byMonth.values()) {
    let over = monthVisits.length - input.quota;
    // Latest first: the dates the old cadence added at the end of a month.
    for (const visit of monthVisits) {
      if (over <= 0) break;
      if (
        visit.generated &&
        visit.status === 'scheduled' &&
        !visit.has_ticket &&
        visit.scheduled_date > today
      ) {
        surplus.push(visit.id);
        over -= 1;
      }
    }
  }

  if (surplus.length === 0) return 0;

  const reason = 'חורג ממספר הביקורים החודשי של המסלול';
  await sql.query(
    `update public.visits
        set status = 'cancelled', cancelled_at = now(), cancelled_reason = $2
      where id = any($1::uuid[])`,
    [surplus, reason],
  );
  await sql.query(
    `insert into public.audit_log
       (actor_type, action, entity_type, entity_id, site_id, previous_value, new_value)
     values (null, 'visit.cancelled', 'visits', $1, $1, $2::jsonb, $3::jsonb)`,
    [
      input.siteId,
      JSON.stringify({ visit_ids: surplus }),
      JSON.stringify({ status: 'cancelled', reason }),
    ],
  );
  return surplus.length;
}

/**
 * Serialises every writer of one site's schedule, until its transaction ends.
 *
 * The generator reads the dates a site already has and writes the ones that
 * are missing. Two transactions doing that for the same site at once — the
 * nightly roll beside the office's "generate now" button, or beside a plan
 * change — both read the same gaps and both fill them: two visits on one day
 * (found by `tests/integration/job-idempotency.test.ts`, 2026-09-27). A
 * transaction-scoped advisory lock keyed on the site makes the second one
 * wait for the first to commit, after which its read sees what was written.
 *
 * Taken before any visit row is touched — by the generator, and by the plan
 * change's withdrawal, which runs before its generation — so two writers
 * never hold visit rows and this lock in opposite orders. Re-entrant within a
 * transaction, so the plan change's generation takes it again at no cost.
 */
async function lockSiteSchedule(sql: SqlExecutor, siteId: string): Promise<void> {
  await sql.query(
    `select pg_advisory_xact_lock(hashtextextended('argaman.site-schedule:' || $1::text, 0))`,
    [siteId],
  );
}

/**
 * Fills the rolling window for one plan version.
 *
 * The window starts today, not at the plan's start date: a plan that began
 * last year should not regenerate a year of history, and a plan starting next
 * month simply produces nothing until the window reaches it.
 *
 * Must run inside a transaction: the schedule lock it takes is released when
 * that transaction ends, and outside one it would end with its own statement.
 */
export async function generateVisitsForPlan(
  sql: SqlExecutor,
  input: { sitePlanId: string; siteId: string; now: Date; from?: IsoDate },
): Promise<GenerationOutcome> {
  await lockSiteSchedule(sql, input.siteId);
  const window = generationWindow(input.now);
  const terms = await planTerms(sql, input.sitePlanId);
  // An archived customer's site (`cancelled`, round 2a item 4, 2026-09-29)
  // is given no visits by anything: a plan change, a first plan, or a roll
  // that read the site as active just before the archive committed. Read
  // under the schedule lock the archive's cancellation also takes, so the
  // two cannot interleave.
  const site = await sql.query<{ status: string }>(
    `select status::text as status from public.sites where id = $1`,
    [input.siteId],
  );
  if (terms === null || site[0]?.status === 'cancelled') {
    return {
      siteId: input.siteId,
      sitePlanId: input.sitePlanId,
      created: 0,
      skipped: 0,
      withdrawn: 0,
    };
  }
  // Only inside the version's own dates, and only inside the window.
  const from = laterOf(input.from ?? window.from, terms.validFrom);
  const to = earlierOf(window.to, terms.lastDay);
  if (from > to) {
    return {
      siteId: input.siteId,
      sitePlanId: input.sitePlanId,
      created: 0,
      skipped: 0,
      withdrawn: 0,
    };
  }
  // Counting starts at the first of the month: visits earlier in the month
  // already use part of its count.
  const monthStart = `${from.slice(0, 7)}-01` as IsoDate;
  const quota = terms.quota;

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
    [input.siteId, monthStart, to],
  );

  const existingDates = existing.map((row) => row.scheduled_date);
  let created = 0;

  for (const row of patterns) {
    const wanted = generateMonthlyVisits({
      pattern: toPattern(row),
      visitsPerMonth: quota,
      from,
      to,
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

  const withdrawn = await withdrawSurplusVisits(sql, {
    siteId: input.siteId,
    quota,
    from,
    to,
    now: input.now,
  });

  // The site's regular technician takes every visit nobody has been sent to
  // yet (round 2a item 9) — the ones just written, and any older gap.
  await assignRegularTechnician(sql, { siteId: input.siteId, fromDate: from });

  return {
    siteId: input.siteId,
    sitePlanId: input.sitePlanId,
    created,
    skipped: existing.length,
    withdrawn,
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
  await lockSiteSchedule(sql, input.siteId);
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

  // Every version in effect on some day of the window — the one rule asked of
  // a range (`isInEffectDuring`): the one in force today, and one already
  // agreed to start inside it. Each generates only within its own dates, so a
  // version ending on the 1st and its successor starting on the 1st never
  // both fill the same month.
  const plans = await database.query<{ id: string; site_id: string }>(
    `select p.id, p.site_id
       from public.site_plans p
       join public.sites s on s.id = p.site_id
      where s.deleted_at is null
        and s.status = 'active'
        and ${inEffectDuringSql('p', '$1::date', '$3::date')}
        and ($2::uuid is null or p.site_id = $2::uuid)
      order by p.site_id, p.valid_from`,
    [window.from, input.siteId ?? null, window.to],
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
    sites: new Set(outcomes.map((outcome) => outcome.siteId)).size,
    visits_created: outcomes.reduce((total, outcome) => total + outcome.created, 0),
    per_site: outcomes,
  };
}

/**
 * The site's regular technician ("טכנאי קבוע", round 2a item 9) takes every
 * scheduled visit of the site, from `fromDate` on, that nobody has been sent
 * to.
 *
 * Only a visit with no live assignment at all is touched: a visit the office
 * gave to somebody else stays theirs. An assignment made here carries no
 * `assigned_by_employee_id` — it is the site's setting at work, not a
 * person's choice — which is how `replaceRegularTechnician` later tells it
 * apart from one the office made by hand.
 *
 * Nothing happens when the site has no regular technician, or when the one
 * named is no longer an active technician or senior technician: a disabled
 * employee is never sent anywhere, and the visits stay "ממתין לשיבוץ".
 */
export async function assignRegularTechnician(
  sql: SqlExecutor,
  input: { siteId: string; fromDate: IsoDate },
): Promise<number> {
  const assigned = await sql.query<{ visit_id: string }>(
    `insert into public.visit_assignments (visit_id, employee_id, role_on_visit)
     select v.id, s.default_technician_id, 'primary'
       from public.visits v
       join public.sites s on s.id = v.site_id
       join public.employees e on e.id = s.default_technician_id
      where v.site_id = $1
        and v.deleted_at is null
        and v.status = 'scheduled'
        and v.scheduled_date >= $2::date
        and e.status = 'active'
        and e.deleted_at is null
        and e.role in ('technician', 'senior_technician')
        and not exists (
          select 1 from public.visit_assignments va
           where va.visit_id = v.id and va.deleted_at is null
        )
     on conflict (visit_id, employee_id) do update
       set role_on_visit = 'primary',
           assigned_by_employee_id = null,
           assigned_at = now(),
           deleted_at = null
     returning visit_id`,
    [input.siteId, input.fromDate],
  );
  return assigned.length;
}

/**
 * A site's regular technician changed: the future visits that were theirs
 * because of the setting move to the new one.
 *
 * "Theirs because of the setting" is an assignment this system made
 * (`assigned_by_employee_id` null) of the previous regular technician, on a
 * future scheduled visit where they are the only one assigned. Those are
 * withdrawn and the new regular technician — or nobody, when the setting was
 * cleared — takes the visit. A visit the office assigned by hand is left as
 * it is. Each withdrawal is audited as `visit.unassigned`, by whoever changed
 * the setting.
 */
export async function replaceRegularTechnician(
  sql: SqlExecutor,
  context: RequestContext,
  input: { siteId: string; previousTechnicianId: string | null; fromDate: IsoDate },
): Promise<{ withdrawn: number; assigned: number }> {
  let withdrawn = 0;
  if (input.previousTechnicianId !== null) {
    const rows = await sql.query<{ visit_id: string }>(
      `update public.visit_assignments va
          set deleted_at = now()
         from public.visits v
        where va.visit_id = v.id
          and v.site_id = $1
          and v.deleted_at is null
          and v.status = 'scheduled'
          and v.scheduled_date >= $3::date
          and va.employee_id = $2
          and va.deleted_at is null
          and va.assigned_by_employee_id is null
          and not exists (
            select 1 from public.visit_assignments other
             where other.visit_id = v.id
               and other.deleted_at is null
               and other.employee_id <> $2
          )
        returning va.visit_id`,
      [input.siteId, input.previousTechnicianId, input.fromDate],
    );
    withdrawn = rows.length;
    for (const row of rows) {
      await writeAuditEntry(sql, context, {
        action: AUDIT_ACTIONS.VISIT_UNASSIGNED,
        entityType: 'visits',
        entityId: row.visit_id,
        siteId: asBranded<SiteId>(input.siteId),
        previousValue: { employee_id: input.previousTechnicianId },
        newValue: { reason: 'החלפת הטכנאי הקבוע של הסניף' },
      });
    }
  }
  const assigned = await assignRegularTechnician(sql, {
    siteId: input.siteId,
    fromDate: input.fromDate,
  });
  return { withdrawn, assigned };
}

// ---------------------------------------------------------------------------
// An employee disabled, a customer archived and restored (owner instruction,
// round 2a item 4, 2026-09-29). Each changes whose visits these are, so the
// writes live here, beside the generator and the regular technician.
// ---------------------------------------------------------------------------

/**
 * A disabled employee's future work goes back to "ממתין לשיבוץ".
 *
 * Every live assignment of theirs on a scheduled visit from `fromDate` on is
 * withdrawn — soft-deleted, as `POST /visits/:id/assign` withdraws one — and
 * each withdrawal is audited as `visit.unassigned` with the reason. The visit
 * itself is not cancelled: the customer is still owed it, and the office
 * gives it to somebody else. A visit in progress or completed, and anything
 * before `fromDate`, is history and is not touched.
 */
export async function withdrawEmployeeFromFutureVisits(
  sql: SqlExecutor,
  context: RequestContext,
  input: { employeeId: string; fromDate: IsoDate; reason: string },
): Promise<number> {
  const rows = await sql.query<{ visit_id: string; site_id: string }>(
    `update public.visit_assignments va
        set deleted_at = now()
       from public.visits v
      where va.visit_id = v.id
        and va.employee_id = $1
        and va.deleted_at is null
        and v.deleted_at is null
        and v.status = 'scheduled'
        and v.scheduled_date >= $2::date
      returning va.visit_id, v.site_id`,
    [input.employeeId, input.fromDate],
  );
  for (const row of rows) {
    await writeAuditEntry(sql, context, {
      action: AUDIT_ACTIONS.VISIT_UNASSIGNED,
      entityType: 'visits',
      entityId: row.visit_id,
      siteId: asBranded<SiteId>(row.site_id),
      previousValue: { employee_id: input.employeeId },
      newValue: { reason: input.reason },
    });
  }
  return rows.length;
}

/**
 * An archived customer's site: its scheduled visits from `fromDate` on are
 * cancelled with the reason.
 *
 * The same act as the office's "ביטול הביקור" (`PATCH /visits/:id/status`),
 * repeated for each visit: status, time and reason on the visit, a
 * `visit.cancelled` audit entry and a `visit_cancelled` business event each.
 * Like that act it leaves the tickets on the visit as they are. A visit in
 * progress or completed, and everything before `fromDate`, is history.
 */
export async function cancelFutureSiteVisits(
  sql: SqlExecutor,
  context: RequestContext,
  input: { siteId: string; fromDate: IsoDate; reason: string },
): Promise<number> {
  // The same lock the generator takes, so a roll running for this site
  // cannot fill a date between this read and the cancellation.
  await lockSiteSchedule(sql, input.siteId);
  const cancelled = await sql.query<{ id: string }>(
    `update public.visits
        set status = 'cancelled', cancelled_at = now(), cancelled_reason = $3
      where site_id = $1
        and deleted_at is null
        and status = 'scheduled'
        and scheduled_date >= $2::date
      returning id`,
    [input.siteId, input.fromDate, input.reason],
  );
  for (const visit of cancelled) {
    await writeAuditEntry(sql, context, {
      action: AUDIT_ACTIONS.VISIT_CANCELLED,
      entityType: 'visits',
      entityId: visit.id,
      siteId: asBranded<SiteId>(input.siteId),
      previousValue: { status: 'scheduled' },
      newValue: { status: 'cancelled', reason: input.reason },
    });
    await recordBusinessEvent(sql, {
      type: 'visit_cancelled',
      relatedEntityType: 'visits',
      relatedEntityId: visit.id,
      siteId: asBranded<SiteId>(input.siteId),
      payload: { from: 'scheduled', to: 'cancelled' },
    });
  }
  return cancelled.length;
}

/**
 * A restored site's rolling window, filled again inside the caller's
 * transaction — the plan versions `rollVisitWindow` would pick, generated
 * the way it generates them, so a restore and its visits commit together.
 * The site must already be `active` in this transaction; the regular
 * technician takes the new visits (`generateVisitsForPlan`).
 */
export async function regenerateSiteWindow(
  sql: SqlExecutor,
  input: { siteId: string; now: Date },
): Promise<number> {
  const window = generationWindow(input.now);
  const plans = await sql.query<{ id: string }>(
    `select p.id
       from public.site_plans p
       join public.sites s on s.id = p.site_id
      where s.deleted_at is null
        and s.status = 'active'
        and ${inEffectDuringSql('p', '$1::date', '$3::date')}
        and p.site_id = $2::uuid
      order by p.valid_from`,
    [window.from, input.siteId, window.to],
  );
  let created = 0;
  for (const plan of plans) {
    const outcome = await generateVisitsForPlan(sql, {
      sitePlanId: plan.id,
      siteId: input.siteId,
      now: input.now,
    });
    created += outcome.created;
  }
  return created;
}
