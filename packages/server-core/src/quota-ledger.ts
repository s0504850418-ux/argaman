import { businessDate, guaranteedVisitsForMonth } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { toIsoString } from './pagination.ts';
import { inEffectOnSql } from './versions-sql.ts';

/**
 * The quota ledger (DECISIONS.md section 40, owner's part C, 2026-09-27).
 *
 * "הזמן בפועל גורע מהמכסה." A month's quota is the plan in force — visits
 * per month (a frozen plan's guaranteed floor) times hours per visit — and
 * what is taken off it is the **actual** time of every visit completed in that
 * business month, one ledger entry per visit (`quota_ledger_entries`, written
 * by a trigger on visits). The catalog's hour per tier is an estimate for
 * planning and pre-approval; it is never deducted. Two books on one quota
 * would contradict each other, and the customer would call.
 *
 * Hours do not roll over (a standing business rule): each month stands alone.
 */

export interface QuotaEntry {
  visit_id: string;
  scheduled_date: IsoDate;
  actual_start_at: string;
  actual_end_at: string;
  minutes: number;
  planned_minutes: number;
}

export interface QuotaPeriod {
  site_id: string;
  period_start: IsoDate;
  period_end: IsoDate;
  plan: {
    id: string;
    plan_type: string;
    visits_per_month: number;
    hours_per_visit: string;
  } | null;
  /** Null when no plan was in force on the first of the month: no quota, not a quota of zero. */
  granted_minutes: number | null;
  used_minutes: number;
  /** Null with no plan. Negative when the month ran over. */
  remaining_minutes: number | null;
  entries: QuotaEntry[];
}

/** "2.50" hours as whole minutes, exactly: numeric(5,2) has two decimals. */
export function hoursToMinutes(hours: string): number {
  const [whole, fraction = '0'] = hours.split('.');
  const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
  return Math.round((hundredths * 60) / 100);
}

/** The first day of the business month an instant falls in. */
export function periodStartOf(instant: Date): IsoDate {
  return `${businessDate(instant).slice(0, 7)}-01` as IsoDate;
}

function periodEnd(periodStart: IsoDate): IsoDate {
  const [year, month] = periodStart.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${periodStart.slice(0, 7)}-${String(last).padStart(2, '0')}` as IsoDate;
}

export async function quotaLedgerFor(
  sql: SqlExecutor,
  siteId: string,
  periodStart: IsoDate,
): Promise<QuotaPeriod> {
  const end = periodEnd(periodStart);

  /*
   * The plan in force on the first of the month — DECISIONS.md §40, "a
   * month's quota is the plan in force on the first of the month", which is
   * the same version the month is billed at (§2, `billPlans`). Through the one
   * rule's SQL shape (`versions-sql.ts`).
   *
   * Until 2026-09-27 this also took "the first to start in it" when no version
   * covered the 1st, so a site whose first plan began on the 30th was granted
   * a whole month's hours for a month it is never billed for (Staging's
   * "משרדי אא": 16 hours for September, from a plan starting 30.09). A month
   * that started with no plan now has no quota, as it has no charge; the plan
   * governs from the next month.
   */
  const plans = await sql.query<{
    id: string;
    plan_type: string;
    visits_per_month: number;
    hours_per_visit: string;
    min_visits_guaranteed: number | null;
  }>(
    `select p.id, p.plan_type::text as plan_type, p.visits_per_month,
            p.hours_per_visit::text as hours_per_visit, p.min_visits_guaranteed
       from public.site_plans p
      where p.site_id = $1 and ${inEffectOnSql('p', '$2::date')}`,
    [siteId, periodStart],
  );
  const plan = plans[0] ?? null;

  const entries = await sql.query<{
    visit_id: string;
    scheduled_date: IsoDate;
    actual_start_at: Date;
    actual_end_at: Date;
    minutes: number;
    planned_minutes: number;
  }>(
    `select q.visit_id, v.scheduled_date::text as scheduled_date,
            q.actual_start_at, q.actual_end_at, q.minutes, v.planned_duration_minutes as planned_minutes
       from public.quota_ledger_entries q
       join public.visits v on v.id = q.visit_id
      where q.site_id = $1 and q.period_start = $2::date
      order by q.actual_start_at`,
    [siteId, periodStart],
  );

  const used = entries.reduce((total, entry) => total + entry.minutes, 0);
  const granted =
    plan === null
      ? null
      : guaranteedVisitsForMonth({
          planType: plan.plan_type,
          visitsPerMonth: plan.visits_per_month,
          minVisitsGuaranteed: plan.min_visits_guaranteed,
        }) * hoursToMinutes(plan.hours_per_visit);

  return {
    site_id: siteId,
    period_start: periodStart,
    period_end: end,
    plan:
      plan === null
        ? null
        : {
            id: plan.id,
            plan_type: plan.plan_type,
            visits_per_month: plan.visits_per_month,
            hours_per_visit: plan.hours_per_visit,
          },
    granted_minutes: granted,
    used_minutes: used,
    remaining_minutes: granted === null ? null : granted - used,
    entries: entries.map((entry) => ({
      visit_id: entry.visit_id,
      scheduled_date: entry.scheduled_date,
      actual_start_at: toIsoString(entry.actual_start_at),
      actual_end_at: toIsoString(entry.actual_end_at),
      minutes: entry.minutes,
      planned_minutes: entry.planned_minutes,
    })),
  };
}

/**
 * Where a ticket planned against a tier stands with the quota: "about an hour,
 * fits in what is left" or "needs approval before the work". The estimate is
 * the tier's hour; the remaining balance is the ledger's for the month the
 * work is scheduled in (the ticket's visit), or the current month.
 */
export interface TicketQuotaFit {
  period_start: IsoDate;
  estimate_minutes: number;
  remaining_minutes: number | null;
  fits: boolean;
  /** An overage for this ticket approved (or proceeded on in an emergency). */
  approved_overage: boolean;
  /** True when the work may not start before an approval (DECISIONS.md section 40). */
  approval_required: boolean;
}

export async function ticketQuotaFit(
  sql: SqlExecutor,
  ticket: { id: string; site_id: string; visit_scheduled_date: IsoDate | null },
  tierQuotaHours: string,
  now: Date,
): Promise<TicketQuotaFit> {
  const period =
    ticket.visit_scheduled_date === null
      ? periodStartOf(now)
      : (`${ticket.visit_scheduled_date.slice(0, 7)}-01` as IsoDate);
  const ledger = await quotaLedgerFor(sql, ticket.site_id, period);
  const estimate = hoursToMinutes(tierQuotaHours);
  const approvals = await sql.query<{ approved: boolean }>(
    `select exists (
       select 1 from public.time_overages o
        where o.ticket_id = $1
          and (o.status in ('approved', 'management_reviewed') or o.emergency_proceed)
     ) as approved`,
    [ticket.id],
  );
  const approved = approvals[0]?.approved === true;
  // No plan in force: there is no quota to fit into, and nothing to approve
  // against it. The work is billed, if at all, by its own mechanisms.
  const fits = ledger.remaining_minutes === null || estimate <= ledger.remaining_minutes;
  return {
    period_start: period,
    estimate_minutes: estimate,
    remaining_minutes: ledger.remaining_minutes,
    fits,
    approved_overage: approved,
    approval_required: !fits && !approved,
  };
}
