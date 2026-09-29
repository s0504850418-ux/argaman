import { addDaysToIsoDate, businessDate, businessLocalToInstant } from '@argaman/business-rules';
import type { RequestContext } from '@argaman/shared-types';
import { SOS_LONG_OPEN_HOURS } from '@argaman/shared-types';

import { SOS_LIVE_CHARGE_EXISTS_SQL } from './billing-service.ts';
import type { SqlExecutor } from './database.ts';
import { demoFilter } from './demo.ts';
import { businessDateSql, inEffectOnSql } from './versions-sql.ts';
import { isLatestResponseSql, isUnresolvedResponseSql } from './visit-responses.ts';

/**
 * "What needs me now" — the first layer of the owner's home screen (owner
 * instruction, 2026-09-27, evening). Six lists, in the owner's order, each row
 * naming the record it opens:
 *
 *   1. an emergency call still open                   → the call
 *   2. an overage the customer approved, waiting for
 *      management's review (STATE_MACHINES.md §4)     → the overage
 *   3. a visit tomorrow with no technician assigned    → the visit
 *      a customer's request to move a future visit
 *      (added in round 2a item 8, 2026-09-29)          → the visit
 *   4. work that is finished and not billed            → where it is billed
 *   5. a customer late in paying                       → the customer card
 *   6. a lead whose follow-up date has passed          → the lead
 *
 * An empty list is an empty array; the screen leaves the row out.
 *
 * Every list is read from columns the schema already carries, through the
 * states the state machines already define, and nothing is estimated. Each
 * returns the first `ATTENTION_ROWS` rows and the full count beside them, so a
 * screen can say "and N more" instead of passing a page off as the total.
 *
 * Two of the six rest on a definition no frozen document gives, and each is
 * resolved in the narrowest way the documents allow, in one place, here:
 *
 *   * **Finished and not billed** is what the billing run (`billing-service.ts`)
 *     would bill and has not: a resolved emergency call with no charge, an
 *     overage past management review, an accepted quote with a site, an
 *     approved surcharge — plus a resolved call closed without a departure,
 *     which is billed only after management decides (DECISIONS.md §39). A call
 *     management waived, a call the run would price at zero, an overage inside
 *     the tolerance and a quote still owned by a lead are not work to bill. A
 *     month's subscription is billed in advance (§2) and is not finished work.
 *   * **Late in paying**: a customer is late when an unpaid charge's own
 *     `due_date` (frozen at issue time from `customer_payment_terms` — see
 *     `customer-payment-terms.ts` and `payment-terms.ts` in business-rules)
 *     has passed, and the customer's whole open balance (ERD.md §8: unpaid
 *     charges with VAT less every credit) is above zero — a general credit
 *     that covers the debt leaves nobody late. A customer with no payment
 *     terms on file yet falls back to the same 30-day rule this screen used
 *     before the field existed (owner instruction, 2026-09-27, in answer to
 *     the navigation round's report: "תנאי תשלום לפי חוזה" — terms vary by
 *     the customer's own contract).
 */

/** How many rows of each list the home screen receives. */
export const ATTENTION_ROWS = 20;

interface Counted {
  total: string;
}

interface OpenSosRow extends Counted {
  id: string;
  site_id: string;
  site_name: string;
  status: string;
  requested_at: Date;
  arrival_target_at: Date;
  commitment_starts_at: Date;
  long_open: boolean;
}

interface OverageRow extends Counted {
  id: string;
  site_id: string;
  site_name: string;
  reason: string;
  estimated_extra_cost: string;
  approved_at: Date | null;
}

interface VisitRow extends Counted {
  id: string;
  site_id: string;
  site_name: string;
  scheduled_start_time: string;
}

interface ChangeRequestRow extends Counted {
  id: string;
  site_id: string;
  site_name: string;
  scheduled_date: string;
  scheduled_start_time: string;
  requested_date: string | null;
  note: string | null;
  responded_at: Date;
  responded_by_name: string;
}

type UnbilledKind = 'sos' | 'overage' | 'quote' | 'surcharge';

interface UnbilledRow extends Counted {
  kind: UnbilledKind;
  id: string;
  site_id: string;
  site_name: string;
  finished_at: Date | null;
  amount: string | null;
  awaiting_decision: boolean;
  needs_the_call: boolean;
}

interface LateCustomerRow extends Counted {
  customer_id: string;
  customer_name: string;
  overdue_amount: string;
  oldest_charge_at: Date;
  /** A `date` column: the driver hands this back as plain text, not a Date. */
  oldest_charge_due_at: string;
  charge_count: string;
}

interface LeadRow extends Counted {
  id: string;
  business_name: string;
  stage: string;
  next_follow_up_at: Date;
}

function listOf<TRow extends Counted, TItem>(
  rows: readonly TRow[],
  serialise: (row: TRow) => TItem,
): { count: number; items: TItem[] } {
  return { count: Number(rows[0]?.total ?? '0'), items: rows.map(serialise) };
}

export async function loadOwnerAttention(
  sql: SqlExecutor,
  context: Pick<RequestContext, 'now' | 'showDemoData'>,
) {
  const now = context.now;
  const today = businessDate(now);
  const tomorrow = addDaysToIsoDate(today, 1);

  // Oldest first: the call that has waited longest is the one somebody owes.
  const openSos = await sql.query<OpenSosRow>(
    `select s.id, s.site_id, si.name as site_name, s.status::text as status,
            s.requested_at, s.arrival_target_at, s.commitment_starts_at,
            s.commitment_starts_at <= $1::timestamptz - make_interval(hours => $2::int) as long_open,
            count(*) over ()::text as total
       from public.sos_requests s
       join public.sites si on si.id = s.site_id
      where s.status not in ('resolved', 'closed_without_service') and s.deleted_at is null${demoFilter(context, 's')}
      order by s.requested_at asc, s.id asc
      limit $3`,
    [now.toISOString(), SOS_LONG_OPEN_HOURS, ATTENTION_ROWS],
  );

  // `approved` is the customer's (or the office's) yes; the overage becomes a
  // charge only after management's review, which is the owner's to give.
  const overages = await sql.query<OverageRow>(
    `select o.id, o.site_id, si.name as site_name, o.reason,
            o.estimated_extra_cost::text as estimated_extra_cost,
            (select max(a.decided_at) from public.overage_approvals a
              where a.time_overage_id = o.id and a.decision = 'approved') as approved_at,
            count(*) over ()::text as total
       from public.time_overages o
       join public.sites si on si.id = o.site_id
      where o.status = 'approved'${demoFilter(context, 'o')}
      order by approved_at asc nulls last, o.created_at asc, o.id asc
      limit $1`,
    [ATTENTION_ROWS],
  );

  // Tomorrow by the business calendar; "no technician" is no live assignment.
  const unassignedVisits = await sql.query<VisitRow>(
    `select v.id, v.site_id, si.name as site_name, v.scheduled_start_time::text as scheduled_start_time,
            count(*) over ()::text as total
       from public.visits v
       join public.sites si on si.id = v.site_id
      where v.scheduled_date = $1::date and v.status = 'scheduled' and v.deleted_at is null${demoFilter(context, 'v')}
        and not exists (
          select 1 from public.visit_assignments va
           where va.visit_id = v.id and va.deleted_at is null
        )
      order by v.scheduled_start_time asc, v.id asc
      limit $2`,
    [tomorrow, ATTENTION_ROWS],
  );

  /*
   * "בקשות לשינוי מועד" (owner instruction, round 2a item 8, 2026-09-29): a
   * future scheduled visit whose customer's latest answer asks to move it.
   * The request moves nothing; the office decides, so it waits here until the
   * office marks it handled ("טופל", round 2b item 8), the visit is cancelled
   * or done, the customer confirms after all, or the day passes. The nearest
   * visit first: it is the one that runs out of time. Read from the answers,
   * which are few, rather than from every future visit.
   */
  const changeRequests = await sql.query<ChangeRequestRow>(
    `select v.id, v.site_id, si.name as site_name, v.scheduled_date::text as scheduled_date,
            v.scheduled_start_time::text as scheduled_start_time,
            r.requested_date::text as requested_date, r.note, r.created_at as responded_at,
            cu.full_name as responded_by_name,
            count(*) over ()::text as total
       from public.visit_customer_responses r
       join public.visits v on v.id = r.visit_id
       join public.sites si on si.id = v.site_id
       join public.customer_users cu on cu.id = r.customer_user_id
      where r.action = 'request_change'
        and ${isLatestResponseSql('r')}
        and ${isUnresolvedResponseSql('r')}
        and v.status = 'scheduled' and v.deleted_at is null and v.scheduled_date >= $1::date${demoFilter(context, 'v')}
      order by v.scheduled_date asc, v.scheduled_start_time asc, v.id asc
      limit $2`,
    [today, ATTENTION_ROWS],
  );

  /*
   * The billing run's own sources, less what it has already billed. For a
   * call, "billed" means a live charge (SOS_LIVE_CHARGE_EXISTS_SQL): one fully
   * offset by a credit is waiting for management again (§39), and a call
   * with no charge at all is waiting for the run. A call the run would price
   * at zero — no agreed rate in its contract terms and a plan rate of zero —
   * is left out, as the run leaves it out.
   */
  const unbilled = await sql.query<UnbilledRow>(
    `with unbilled as (
       select 'sos'::text as kind, s.id, s.site_id, s.resolved_at as finished_at, null::text as amount,
              (s.technician_arrived_at is not null and s.technician_departed_at is null) as awaiting_decision,
              (s.technician_arrived_at is null or s.technician_departed_at is null) as needs_the_call
         from public.sos_requests s
        where s.status = 'resolved' and s.deleted_at is null and s.billing_waived_at is null${demoFilter(context, 's')}
          and (
            (s.technician_arrived_at is not null and s.technician_departed_at is null
              and not ${SOS_LIVE_CHARGE_EXISTS_SQL})
            or not exists (
              select 1 from public.charges c where c.charge_type = 'sos' and c.source_id = s.id
            )
          )
          and not (
            s.technician_departed_at is not null
            and (select t.agreed_sos_rate from public.site_contract_terms t
                  where t.id = s.contract_terms_id) is null
            and coalesce((
              select p.sos_hourly_rate from public.site_plans p
               where p.site_id = s.site_id
                 and ${inEffectOnSql('p', businessDateSql('s.requested_at'))}
               limit 1
            ), -1) = 0
          )
       union all
       select 'overage', o.id, o.site_id, o.management_reviewed_at, o.estimated_extra_cost::text, false, false
         from public.time_overages o
        where o.status = 'management_reviewed' and not o.tolerance_applied
          and o.estimated_extra_cost > 0${demoFilter(context, 'o')}
          and not exists (
            select 1 from public.charges c where c.charge_type = 'overage' and c.source_id = o.id
          )
       union all
       select 'quote', q.id, q.site_id, q.closed_at, q.agreed_price::text, false, false
         from public.quotes q
        where q.outcome = 'accepted' and q.deleted_at is null and q.site_id is not null
          and q.agreed_price > 0${demoFilter(context, 'q')}
          and not exists (
            select 1 from public.charges c where c.charge_type = 'quote_work' and c.source_id = q.id
          )
       union all
       select 'surcharge', a.id, a.site_id, a.decided_at, a.amount::text, false, false
         from public.surcharge_applications a
        where a.status = 'approved'${demoFilter(context, 'a')}
          and not exists (
            select 1 from public.charges c where c.charge_type = 'surcharge' and c.source_id = a.id
          )
     )
     select u.kind, u.id, u.site_id, si.name as site_name, u.finished_at, u.amount,
            u.awaiting_decision, u.needs_the_call, count(*) over ()::text as total
       from unbilled u
       join public.sites si on si.id = u.site_id
      order by u.finished_at asc nulls last, u.id asc
      limit $1`,
    [ATTENTION_ROWS],
  );

  /*
   * What is left of each charge is its amount with VAT less the credits tied
   * to it. The customer's open balance is the same formula as the credit
   * ceiling's (§31, `customerOpenBalance`): arithmetic about one customer,
   * so the demonstration switch does not reach it; the list itself is
   * filtered like every other list.
   */
  const lateCustomers = await sql.query<LateCustomerRow>(
    `with overdue as (
       select si.customer_id, c.created_at, c.due_date,
              c.amount + c.vat_amount
                - coalesce((select sum(n.amount) from public.credit_notes n where n.related_charge_id = c.id), 0)
                as remaining
         from public.charges c
         join public.sites si on si.id = c.site_id
        where c.status = 'unpaid'${demoFilter(context, 'c')}
          and c.due_date <= $1::date
     ),
     per_customer as (
       select customer_id, sum(remaining) as overdue_amount,
              min(created_at) as oldest_charge_at, min(due_date) as oldest_charge_due_at,
              count(*) as charge_count
         from overdue
        where remaining > 0
        group by customer_id
     ),
     balance as (
       select p.customer_id,
              (select coalesce(sum(c.amount + c.vat_amount), 0)
                 from public.charges c join public.sites s on s.id = c.site_id
                where s.customer_id = p.customer_id and c.status = 'unpaid')
              - (select coalesce(sum(n.amount), 0)
                   from public.credit_notes n join public.sites s on s.id = n.site_id
                  where s.customer_id = p.customer_id) as open_balance
         from per_customer p
     )
     select cu.id as customer_id, cu.name as customer_name,
            least(p.overdue_amount, b.open_balance)::numeric(14, 2)::text as overdue_amount,
            p.oldest_charge_at, p.oldest_charge_due_at::text as oldest_charge_due_at,
            p.charge_count::text as charge_count,
            count(*) over ()::text as total
       from per_customer p
       join balance b on b.customer_id = p.customer_id
       join public.customers cu on cu.id = p.customer_id
      where cu.deleted_at is null and b.open_balance > 0${demoFilter(context, 'cu')}
      order by p.oldest_charge_due_at asc, cu.id asc
      limit $2`,
    [businessDate(now), ATTENTION_ROWS],
  );

  // The CRM's own "overdue" (routes/leads.ts): a follow-up before the start
  // of today in Jerusalem, on a lead still in play.
  const overdueLeads = await sql.query<LeadRow>(
    `select l.id, l.business_name, l.stage::text as stage, l.next_follow_up_at,
            count(*) over ()::text as total
       from public.leads l
      where l.deleted_at is null${demoFilter(context, 'l')}
        and l.next_follow_up_at is not null
        and l.next_follow_up_at < $1::timestamptz
        and l.stage not in ('won', 'lost')
      order by l.next_follow_up_at asc, l.id asc
      limit $2`,
    [businessLocalToInstant(today).toISOString(), ATTENTION_ROWS],
  );

  return {
    rows_per_list: ATTENTION_ROWS,
    open_sos: listOf(openSos, (row) => ({
      id: row.id,
      site_id: row.site_id,
      site_name: row.site_name,
      status: row.status,
      requested_at: row.requested_at.toISOString(),
      arrival_target_at: row.arrival_target_at.toISOString(),
      commitment_starts_at: row.commitment_starts_at.toISOString(),
      /** Open more than SOS_LONG_OPEN_HOURS after the commitment started (§39). */
      long_open: row.long_open,
    })),
    overages_awaiting_review: listOf(overages, (row) => ({
      id: row.id,
      site_id: row.site_id,
      site_name: row.site_name,
      reason: row.reason,
      estimated_extra_cost: row.estimated_extra_cost,
      approved_at: row.approved_at === null ? null : row.approved_at.toISOString(),
    })),
    unassigned_visits_tomorrow: {
      date: tomorrow,
      ...listOf(unassignedVisits, (row) => ({
        id: row.id,
        site_id: row.site_id,
        site_name: row.site_name,
        scheduled_start_time: row.scheduled_start_time,
      })),
    },
    /** A customer asked to move a future visit (round 2a item 8) → the visit. */
    visit_change_requests: listOf(changeRequests, (row) => ({
      id: row.id,
      site_id: row.site_id,
      site_name: row.site_name,
      scheduled_date: row.scheduled_date,
      scheduled_start_time: row.scheduled_start_time,
      requested_date: row.requested_date,
      note: row.note,
      responded_at: row.responded_at.toISOString(),
      responded_by_name: row.responded_by_name,
    })),
    unbilled_work: listOf(unbilled, (row) => ({
      kind: row.kind,
      id: row.id,
      site_id: row.site_id,
      site_name: row.site_name,
      finished_at: row.finished_at === null ? null : row.finished_at.toISOString(),
      /** Before VAT; null for a call, which the run prices from its times. */
      amount: row.amount,
      /** A call closed without a departure: management decides first (§39). */
      awaiting_decision: row.awaiting_decision,
      /** Billed from the call itself, not by the run: no arrival or departure. */
      needs_the_call: row.needs_the_call,
    })),
    late_customers: listOf(lateCustomers, (row) => ({
      customer_id: row.customer_id,
      customer_name: row.customer_name,
      /** With VAT, less credits; never more than the customer's open balance. */
      overdue_amount: row.overdue_amount,
      oldest_charge_at: row.oldest_charge_at.toISOString(),
      /** The oldest overdue charge's own due date — varies per customer (payment terms). */
      oldest_charge_due_at: row.oldest_charge_due_at,
      charge_count: Number(row.charge_count),
    })),
    overdue_leads: listOf(overdueLeads, (row) => ({
      id: row.id,
      business_name: row.business_name,
      stage: row.stage,
      next_follow_up_at: row.next_follow_up_at.toISOString(),
    })),
  };
}

export type OwnerAttention = Awaited<ReturnType<typeof loadOwnerAttention>>;
