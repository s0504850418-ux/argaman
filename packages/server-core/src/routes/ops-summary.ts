import { businessDate, businessMonthBounds } from '@argaman/business-rules';

import { assertAuthorized } from '../authorization.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The operations dashboard (owner instruction, round 2d item 1.6): the top of
 * the home screen, for the owner and the office, with no money in it.
 *
 * Four numbers. "A visit" here is what the owner defined it to be — **a
 * technician arriving at a site, for any reason**: the arrival mark in the
 * data model is `visits.actual_start_at`, written when the technician starts
 * the work (the check-in that moves the visit to `in_progress`), and an
 * emergency's arrival is `sos_requests.technician_arrived_at`. So:
 *
 * - `technicians_in_field` — arrived and not finished, right now: the
 *   distinct employees holding a live assignment on one of today's
 *   `in_progress` visits, together with the handler of any open emergency
 *   whose arrival is recorded and departure is not. One person on both counts
 *   once.
 * - `customers.active` — customers in status `active`, current state.
 * - `visits.today` / `visits.month` — planned: visits scheduled in the
 *   window, cancelled ones left out; done (`בוצעו`): of them, the ones whose
 *   arrival happened (`actual_start_at` set — in progress or completed). The
 *   month is the business month in `Asia/Jerusalem`.
 *
 * Counts only, `count(*)` over columns the schema already carries — nothing
 * derived, no new table, no migration. Its own matrix row (`ops_summary`,
 * read: owner and office) rather than a widening of `financial_dashboard`,
 * which stays the owner's alone; a technician or a customer is refused.
 */

interface OpsCountRow {
  technicians_in_field: string;
  active_customers: string;
  today_planned: string;
  today_done: string;
  month_planned: string;
  month_done: string;
}

export const opsSummaryRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/ops-summary',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'ops_summary',
      action: 'read',
    });

    const today = businessDate(context.now);
    const month = businessMonthBounds(context.now);

    const [counts] = await database.query<OpsCountRow>(
      `select
         (select count(distinct held.employee_id) from (
            select va.employee_id
              from public.visit_assignments va
              join public.visits v on v.id = va.visit_id
             where va.deleted_at is null
               and v.deleted_at is null${demoFilter(context, 'v')}
               and v.status = 'in_progress'
               and v.scheduled_date = $1::date
            union
            -- An emergency's handler on site: arrived, not departed, the call
            -- still open. Escalation hands the call over, so the escalated-to
            -- employee is the one standing there when it is set.
            select coalesce(s.escalated_to_employee_id, s.claimed_by_employee_id)
              from public.sos_requests s
             where s.deleted_at is null${demoFilter(context, 's')}
               and s.status not in ('resolved', 'closed_without_service')
               and s.technician_arrived_at is not null
               and s.technician_departed_at is null
               and coalesce(s.escalated_to_employee_id, s.claimed_by_employee_id) is not null
          ) held)::text as technicians_in_field,
         (select count(*) from public.customers
           where status = 'active' and deleted_at is null${demoFilter(context, 'customers')})::text as active_customers,
         (select count(*) from public.visits
           where deleted_at is null and status <> 'cancelled'${demoFilter(context, 'visits')}
             and scheduled_date = $1::date)::text as today_planned,
         (select count(*) from public.visits
           where deleted_at is null and status <> 'cancelled'${demoFilter(context, 'visits')}
             and scheduled_date = $1::date and actual_start_at is not null)::text as today_done,
         (select count(*) from public.visits
           where deleted_at is null and status <> 'cancelled'${demoFilter(context, 'visits')}
             and scheduled_date between $2::date and $3::date)::text as month_planned,
         (select count(*) from public.visits
           where deleted_at is null and status <> 'cancelled'${demoFilter(context, 'visits')}
             and scheduled_date between $2::date and $3::date
             and actual_start_at is not null)::text as month_done`,
      [today, month.from, month.to],
    );

    return {
      status: 200,
      body: success(
        {
          as_of: context.now.toISOString(),
          today,
          month: { from: month.from, to: month.to },
          technicians_in_field: Number(counts?.technicians_in_field ?? '0'),
          customers: { active: Number(counts?.active_customers ?? '0') },
          visits: {
            today: {
              planned: Number(counts?.today_planned ?? '0'),
              done: Number(counts?.today_done ?? '0'),
            },
            month: {
              planned: Number(counts?.month_planned ?? '0'),
              done: Number(counts?.month_done ?? '0'),
            },
          },
        },
        meta,
      ),
    };
  },
};

export const opsSummaryRoutes = [opsSummaryRoute];
