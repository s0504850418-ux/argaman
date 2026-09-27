import { addDaysToIsoDate, businessDate, businessLocalToInstant } from '@argaman/business-rules';
import { LEAD_STAGES } from '@argaman/shared-types';
import type { LeadStage } from '@argaman/shared-types';

import { assertAuthorized } from '../authorization.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The CRM dashboard.
 *
 * Direct, defensible aggregates and nothing else. There is no forecast, no
 * score and no projected revenue here, and their absence is the point: every
 * number on this screen is a count of rows that exist, and a person can
 * reproduce any of them by opening the list with the matching filter. A
 * forecast would be a claim about the future dressed as a measurement, and
 * nobody has decided how this business would make one.
 *
 * "Today" and "overdue" are business-date comparisons, computed from the same
 * two instants the list endpoint uses, so the dashboard's count and the list's
 * contents cannot disagree.
 */

interface StageCountRow {
  stage: LeadStage;
  count: string;
}

interface TotalsRow {
  new_leads: string;
  open_leads: string;
  unassigned: string;
  won: string;
  lost: string;
  converted: string;
  due_today: string;
  overdue: string;
  no_follow_up: string;
}

export const crmDashboardRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/crm/dashboard',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'leads',
      action: 'read',
    });

    const today = businessDate(context.now);
    const dayStart = businessLocalToInstant(today).toISOString();
    const nextDayStart = businessLocalToInstant(addDaysToIsoDate(today, 1)).toISOString();
    // Thirty days is the window "new leads" is counted over. Stated as a
    // constant rather than a parameter, so the headline number means the same
    // thing every time somebody looks at it.
    const windowStart = businessLocalToInstant(addDaysToIsoDate(today, -30)).toISOString();

    const stageRows = await database.query<StageCountRow>(
      `select stage::text as stage, count(*)::text as count
         from public.leads
        where deleted_at is null${demoFilter(context, 'leads')}
        group by stage`,
      [],
    );

    const totalsRows = await database.query<TotalsRow>(
      `select
         count(*) filter (where created_at >= $1::timestamptz)::text as new_leads,
         count(*) filter (where stage not in ('won', 'lost'))::text as open_leads,
         count(*) filter (
           where stage not in ('won', 'lost') and assigned_employee_id is null
         )::text as unassigned,
         count(*) filter (where stage = 'won')::text as won,
         count(*) filter (where stage = 'lost')::text as lost,
         count(*) filter (where converted_at is not null)::text as converted,
         count(*) filter (
           where stage not in ('won', 'lost')
             and next_follow_up_at >= $2::timestamptz
             and next_follow_up_at < $3::timestamptz
         )::text as due_today,
         count(*) filter (
           where stage not in ('won', 'lost')
             and next_follow_up_at is not null
             and next_follow_up_at < $2::timestamptz
         )::text as overdue,
         count(*) filter (
           where stage not in ('won', 'lost') and next_follow_up_at is null
         )::text as no_follow_up
       from public.leads
      where deleted_at is null${demoFilter(context, 'leads')}`,
      [windowStart, dayStart, nextDayStart],
    );

    const totals = totalsRows[0];
    const byStage = new Map(stageRows.map((row) => [row.stage, Number(row.count)]));

    return {
      status: 200,
      body: success(
        {
          as_of: context.now.toISOString(),
          business_date: today,
          new_leads_last_30_days: Number(totals?.new_leads ?? '0'),
          open_leads: Number(totals?.open_leads ?? '0'),
          unassigned: Number(totals?.unassigned ?? '0'),
          won: Number(totals?.won ?? '0'),
          lost: Number(totals?.lost ?? '0'),
          converted: Number(totals?.converted ?? '0'),
          follow_ups_due_today: Number(totals?.due_today ?? '0'),
          follow_ups_overdue: Number(totals?.overdue ?? '0'),
          open_without_follow_up: Number(totals?.no_follow_up ?? '0'),
          // Every stage appears, including the empty ones. A pipeline with a
          // stage missing reads as though nothing ever passes through it.
          by_stage: LEAD_STAGES.map((stage) => ({
            stage,
            count: byStage.get(stage) ?? 0,
          })),
        },
        meta,
      ),
    };
  },
};

export const crmDashboardRoutes = [crmDashboardRoute];
