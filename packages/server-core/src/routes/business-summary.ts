import { businessDate } from '@argaman/business-rules';
import { SOS_LONG_OPEN_HOURS, TIER_GAP_FLAG_RATIO } from '@argaman/shared-types';

import { assertAuthorized } from '../authorization.ts';
import { SOS_LIVE_CHARGE_EXISTS_SQL } from '../billing-service.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { loadOwnerAttention } from '../owner-attention.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The owner's home screen, the half of it that is not money.
 *
 * The owner asked (2026-09-23) for a landing screen that answers "how is the
 * business" at a glance: how many customers and sites are active, what today
 * holds, what is open. The money half of that screen already exists as
 * `GET /financial-dashboard`, bounded to the month by the client; this is the
 * rest, and it is counts only. Every number here is `count(*)` over a column
 * the schema already carries, grouped by a status the state machines already
 * define. Nothing is derived, averaged or compared with a target.
 *
 * It exists as an endpoint rather than as six list reads because the list
 * endpoints answer with a page, and a page is a floor rather than a count.
 * "Active sites: 200+" is not an answer to the owner's question.
 *
 * Owner only, through the matrix row that already names the owner's
 * dashboard: `PERMISSION_MATRIX.md` grants "Financial Dashboard (R, VF)" to
 * `owner_admin` alone. This is the read half of that same screen. No
 * permission is added and none is widened: the office and the seniors land on
 * the attention board they always had, and a customer user never reaches it.
 *
 * Since 2026-09-27 (evening) it also carries `attention`, the first layer of
 * the owner's home — "what needs me now": six short lists of records rather
 * than counts, built in `owner-attention.ts` under the same matrix row. The
 * same screen, the same one reader.
 */

interface CountRow {
  active_customers: string;
  active_sites: string;
  open_sos: string;
  awaiting_billing_decision: string;
  technicians_in_field: string;
}

interface LongOpenSosRow {
  id: string;
  site_id: string;
  site_name: string;
  status: string;
  commitment_starts_at: Date;
  technician_arrived_at: Date | null;
}

interface StatusCountRow {
  status: string;
  count: string;
}

interface OldestSosRow {
  id: string;
  site_id: string;
  site_name: string;
  status: string;
  requested_at: Date;
  arrival_target_at: Date;
}

const VISIT_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled'] as const;
/** The statuses in which a ticket is still somebody's work (STATE_MACHINES.md section 1). */
const OPEN_TICKET_STATUSES = ['open', 'assigned_to_visit', 'in_progress'] as const;

function countsByStatus<TStatus extends string>(
  rows: readonly StatusCountRow[],
  statuses: readonly TStatus[],
): Record<TStatus, number> {
  const result = {} as Record<TStatus, number>;
  for (const status of statuses) {
    result[status] = Number(rows.find((row) => row.status === status)?.count ?? '0');
  }
  return result;
}

export const businessSummaryRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/business-summary',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'financial_dashboard',
      action: 'read',
    });

    const today = businessDate(context.now);

    const [counts] = await database.query<CountRow>(
      `select
         (select count(*) from public.customers
           where status = 'active' and deleted_at is null${demoFilter(context, 'customers')})::text as active_customers,
         (select count(*) from public.sites
           where status = 'active' and deleted_at is null${demoFilter(context, 'sites')})::text as active_sites,
         (select count(*) from public.sos_requests
           where status not in ('resolved', 'closed_without_service') and deleted_at is null${demoFilter(context, 'sos_requests')})::text as open_sos,
         -- Closed with an arrival and no departure, not yet decided, no live
         -- charge (DECISIONS.md section 39): billed only after a decision.
         (select count(*) from public.sos_requests s
           where s.status = 'resolved' and s.deleted_at is null${demoFilter(context, 's')}
             and s.technician_arrived_at is not null
             and s.technician_departed_at is null
             and s.billing_waived_at is null
             and not ${SOS_LIVE_CHARGE_EXISTS_SQL})::text as awaiting_billing_decision,
         -- "Technicians in the field now" (DECISIONS.md section 28, amended
         -- 2026-09-29): the distinct technicians on live assignments of
         -- today's visits that are in progress. Counted once however many
         -- such visits one person holds; a withdrawn assignment counts nobody.
         (select count(distinct va.employee_id)
            from public.visit_assignments va
            join public.visits v on v.id = va.visit_id
           where va.deleted_at is null
             and v.status = 'in_progress'
             and v.scheduled_date = $1::date
             and v.deleted_at is null${demoFilter(context, 'v')})::text as technicians_in_field`,
      [today],
    );

    // Still open six hours after the commitment started (DECISIONS.md
    // section 39): on the owner's list the same day, while it is open — not
    // after it has been billed. A forgotten closing is the usual cause.
    const longOpen = await database.query<LongOpenSosRow>(
      `select s.id, s.site_id, si.name as site_name, s.status::text as status,
              s.commitment_starts_at, s.technician_arrived_at
         from public.sos_requests s
         join public.sites si on si.id = s.site_id
        where s.status not in ('resolved', 'closed_without_service') and s.deleted_at is null${demoFilter(context, 's')}
          and s.commitment_starts_at <= $1::timestamptz - make_interval(hours => $2::int)
        order by s.commitment_starts_at asc, s.id asc
        limit 20`,
      [context.now.toISOString(), SOS_LONG_OPEN_HOURS],
    );

    // Today by the business calendar: a visit is scheduled on a date, not at
    // an instant, so the comparison is date to date.
    const visitRows = await database.query<StatusCountRow>(
      `select status::text as status, count(*)::text as count
         from public.visits
        where scheduled_date = $1::date and deleted_at is null${demoFilter(context, 'visits')}
        group by status`,
      [today],
    );

    const ticketRows = await database.query<StatusCountRow>(
      `select status::text as status, count(*)::text as count
         from public.tickets
        where status::text = any($1::text[]) and deleted_at is null${demoFilter(context, 'tickets')}
        group by status`,
      [[...OPEN_TICKET_STATUSES]],
    );

    // The call that has been waiting longest is the one the tile opens: an
    // emergency is answered by a person, not by a list.
    const oldestRows = await database.query<OldestSosRow>(
      `select s.id, s.site_id, si.name as site_name, s.status::text as status,
              s.requested_at, s.arrival_target_at
         from public.sos_requests s
         join public.sites si on si.id = s.site_id
        where s.status not in ('resolved', 'closed_without_service') and s.deleted_at is null${demoFilter(context, 's')}
        order by s.requested_at asc, s.id asc
        limit 1`,
    );
    const oldest = oldestRows[0];

    /*
     * Tickets closed this business month whose actual time differs from their
     * tier's hour by more than the threshold (DECISIONS.md section 40): the
     * tier is an estimate, and a large gap is management's to look at.
     */
    const monthStart = `${today.slice(0, 7)}-01`;
    const gapRows = await database.query<{
      id: string;
      title: string;
      site_id: string;
      site_name: string;
      tier_code: string;
      estimate_minutes: number;
      actual_minutes: number;
    }>(
      `with closed as (
         select t.id, t.title, t.site_id, si.name as site_name, r.code as tier_code,
                round(r.quota_hours * 60)::integer as estimate_minutes,
                (select min(h.changed_at) from public.ticket_status_history h
                  where h.ticket_id = t.id and h.to_status in ('done', 'incomplete')) as closed_at,
                (select min(h.changed_at) from public.ticket_status_history h
                  where h.ticket_id = t.id and h.to_status = 'in_progress') as started_at
           from public.tickets t
           join public.maintenance_rate_tiers r on r.id = t.maintenance_tier_id
           join public.sites si on si.id = t.site_id
          where t.deleted_at is null and t.status in ('done', 'incomplete')${demoFilter(context, 't')}
       )
       select id, title, site_id, site_name, tier_code, estimate_minutes,
              round(extract(epoch from (closed_at - started_at)) / 60.0)::integer as actual_minutes
         from closed
        where started_at is not null and closed_at is not null
          and (closed_at at time zone 'Asia/Jerusalem')::date >= $1::date
          and estimate_minutes > 0
          and abs(extract(epoch from (closed_at - started_at)) / 60.0 - estimate_minutes)
              > $2::numeric * estimate_minutes
        order by closed_at desc
        limit 20`,
      [monthStart, String(TIER_GAP_FLAG_RATIO)],
    );

    const attention = await loadOwnerAttention(database, context);

    return {
      status: 200,
      body: success(
        {
          as_of: today,
          attention,
          tickets_tier_gap: gapRows,
          customers: { active: Number(counts?.active_customers ?? '0') },
          sites: { active: Number(counts?.active_sites ?? '0') },
          visits_today: countsByStatus(visitRows, VISIT_STATUSES),
          /** Distinct technicians on today's visits in progress (§28, amended 2026-09-29). */
          technicians_in_field: Number(counts?.technicians_in_field ?? '0'),
          tickets_open: countsByStatus(ticketRows, OPEN_TICKET_STATUSES),
          sos_open: {
            count: Number(counts?.open_sos ?? '0'),
            oldest:
              oldest === undefined
                ? null
                : {
                    id: oldest.id,
                    site_id: oldest.site_id,
                    site_name: oldest.site_name,
                    status: oldest.status,
                    requested_at: oldest.requested_at.toISOString(),
                    arrival_target_at: oldest.arrival_target_at.toISOString(),
                  },
            /** Open more than SOS_LONG_OPEN_HOURS after the commitment started. */
            long_open_hours: SOS_LONG_OPEN_HOURS,
            long_open: longOpen.map((row) => ({
              id: row.id,
              site_id: row.site_id,
              site_name: row.site_name,
              status: row.status,
              commitment_starts_at: row.commitment_starts_at.toISOString(),
              technician_arrived_at:
                row.technician_arrived_at === null ? null : row.technician_arrived_at.toISOString(),
            })),
            awaiting_billing_decision: Number(counts?.awaiting_billing_decision ?? '0'),
          },
        },
        meta,
      ),
    };
  },
};

export const businessSummaryRoutes = [businessSummaryRoute];
