import { API_ERROR_CODES } from '@argaman/shared-types';
import type {
  IsoDate,
  RequestContext,
  SiteId,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';
import { inEffectOnSql } from './versions-sql.ts';

/**
 * Reads the handlers need before they can decide anything.
 *
 * These run as service_role and therefore bypass RLS. That is the point of the
 * API-layer authorization check: a handler loads the record, learns which site
 * it belongs to and whether the caller is attached to it, and only then asks
 * whether the caller may proceed. Loading first and authorizing second is what
 * makes an ownership check possible at all.
 *
 * Every loader raises a plain not-found for a record outside the caller's
 * reach rather than a distinct error, so probing the API cannot map out data
 * the caller cannot see.
 */

export interface TicketRecord {
  id: string;
  site_id: string;
  visit_id: string | null;
  title: string;
  description: string | null;
  status: TicketStatus;
  priority: string;
  version: number;
  created_by_customer_user_id: string | null;
  created_by_employee_id: string | null;
  incomplete_reason: string | null;
  created_at: Date;
  /** The date of the visit this ticket sits on, for the cancellation window. */
  visit_scheduled_date: IsoDate | null;
  /** Its start time, so a client need not fetch the visit to show one line. */
  visit_scheduled_start_time: string | null;
  /** An "after" attachment exists, whether or not its upload has finished. */
  has_after_photo: boolean;
  /** The catalog tier the work is planned against (DECISIONS.md section 40). */
  maintenance_tier_id: string | null;
  tier_code: string | null;
  tier_name: string | null;
  tier_quota_hours: string | null;
  /** Actual time, in-progress to done, from the status history. Null until known. */
  actual_minutes: number | null;
  /**
   * The visit this ticket was left unfinished on, when completing that visit
   * carried it here automatically (round 2c part D.6). Null otherwise.
   */
  carried_from_visit_id: string | null;
}

/**
 * The columns a ticket's catalog fields are read from, for a query that
 * names the ticket `alias`: the tier, and the actual time from its own status
 * history — the first move into work to the first move out of it (done or
 * incomplete). Server clock, like every other time the system records.
 */
export function ticketCatalogColumns(alias: string): string {
  return `${alias}.maintenance_tier_id,
            (select r.code from public.maintenance_rate_tiers r where r.id = ${alias}.maintenance_tier_id) as tier_code,
            (select r.name from public.maintenance_rate_tiers r where r.id = ${alias}.maintenance_tier_id) as tier_name,
            (select r.quota_hours::text from public.maintenance_rate_tiers r where r.id = ${alias}.maintenance_tier_id) as tier_quota_hours,
            (select round(extract(epoch from (
                      (select min(h.changed_at) from public.ticket_status_history h
                        where h.ticket_id = ${alias}.id and h.to_status in ('done', 'incomplete'))
                    - (select min(h.changed_at) from public.ticket_status_history h
                        where h.ticket_id = ${alias}.id and h.to_status = 'in_progress')
                    )) / 60.0)::integer) as actual_minutes`;
}

export async function loadTicket(sql: SqlExecutor, ticketId: string): Promise<TicketRecord> {
  const rows = await sql.query<TicketRecord>(
    `select t.id, t.site_id, t.visit_id, t.title, t.description, t.status, t.priority,
            t.version, t.created_by_customer_user_id, t.created_by_employee_id,
            t.incomplete_reason, t.created_at,
            v.scheduled_date as visit_scheduled_date,
            v.scheduled_start_time as visit_scheduled_start_time,
            exists (
              select 1 from public.ticket_attachments a
               where a.ticket_id = t.id
                 and a.tag = 'after'
                 and a.deleted_at is null
                 and a.upload_status <> 'failed'
            ) as has_after_photo,
            ${ticketCatalogColumns('t')},
            -- The carry-over's origin (round 2c part D.6), derived exactly as
            -- the visit routes derive it: the carrying transaction completes
            -- the old visit, so that visit's actual_end_at IS the history
            -- row's changed_at; a move made by hand matches nothing.
            (select v_prev.id
               from public.ticket_status_history h
               join public.visits v_prev
                 on v_prev.site_id = t.site_id
                and v_prev.status = 'completed'
                and v_prev.actual_end_at = h.changed_at
                and v_prev.deleted_at is null
              where h.ticket_id = t.id
                and h.from_status = 'incomplete'
                and h.to_status = 'assigned_to_visit'
                and v_prev.id <> t.visit_id
              order by h.changed_at desc
              limit 1) as carried_from_visit_id
       from public.tickets t
       left join public.visits v on v.id = t.visit_id
      where t.id = $1 and t.deleted_at is null`,
    [ticketId],
  );

  const ticket = rows[0];
  if (ticket === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקריאה לא נמצאה.');
  }
  return ticket;
}

export interface VisitRecord {
  id: string;
  site_id: string;
  site_plan_id: string;
  scheduled_date: IsoDate;
  scheduled_start_time: string;
  planned_duration_minutes: number;
  status: VisitStatus;
  version: number;
  actual_start_at: Date | null;
  actual_end_at: Date | null;
  /** Every ticket on the visit has reached done, incomplete or cancelled. */
  all_tickets_terminal: boolean;
}

export async function loadVisit(sql: SqlExecutor, visitId: string): Promise<VisitRecord> {
  const rows = await sql.query<VisitRecord>(
    `select v.id, v.site_id, v.site_plan_id, v.scheduled_date, v.scheduled_start_time,
            v.planned_duration_minutes, v.status, v.version, v.actual_start_at, v.actual_end_at,
            not exists (
              select 1 from public.tickets t
               where t.visit_id = v.id
                 and t.deleted_at is null
                 and t.status not in ('done', 'incomplete', 'cancelled')
            ) as all_tickets_terminal
       from public.visits v
      where v.id = $1 and v.deleted_at is null`,
    [visitId],
  );

  const visit = rows[0];
  if (visit === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הביקור לא נמצא.');
  }
  return visit;
}

export async function loadSite(
  sql: SqlExecutor,
  siteId: string,
): Promise<{ id: string; customer_id: string; name: string; status: string }> {
  const rows = await sql.query<{ id: string; customer_id: string; name: string; status: string }>(
    `select id, customer_id, name, status
       from public.sites where id = $1 and deleted_at is null`,
    [siteId],
  );

  const site = rows[0];
  if (site === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הסניף לא נמצא.');
  }
  return site;
}

export async function loadCustomer(
  sql: SqlExecutor,
  customerId: string,
): Promise<{ id: string; name: string }> {
  const rows = await sql.query<{ id: string; name: string }>(
    `select id, name from public.customers where id = $1 and deleted_at is null`,
    [customerId],
  );

  const customer = rows[0];
  if (customer === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הלקוח לא נמצא.');
  }
  return customer;
}

/** True when the employee holds an assignment on the visit. */
export async function isAssignedToVisit(
  sql: SqlExecutor,
  visitId: string,
  employeeId: string,
): Promise<boolean> {
  const rows = await sql.query<{ exists: boolean }>(
    `select exists (
       select 1 from public.visit_assignments
        where visit_id = $1 and employee_id = $2 and deleted_at is null
     ) as exists`,
    [visitId, employeeId],
  );
  return rows[0]?.exists ?? false;
}

/**
 * Whether the caller counts as attached to a ticket, which is what the
 * matrix's own-scope means for tickets.
 *
 * A technician is attached through the visit assignment. A customer user is
 * attached through the site, which their tenant scope already bounds.
 */
export async function isAttachedToTicket(
  sql: SqlExecutor,
  context: RequestContext,
  ticket: TicketRecord,
): Promise<boolean> {
  if (context.actor.kind === 'customer_user') {
    return context.tenant.siteIds.includes(ticket.site_id as SiteId);
  }
  if (ticket.visit_id === null) return false;
  return isAssignedToVisit(sql, ticket.visit_id, context.actor.employeeId);
}

/** The plan version in force for a site on a given business date — the one rule (`versions-sql.ts`). */
export async function loadActiveSitePlan(
  sql: SqlExecutor,
  siteId: string,
  onDate: IsoDate,
): Promise<{ id: string; monthly_price: string; visits_per_month: number } | null> {
  const rows = await sql.query<{ id: string; monthly_price: string; visits_per_month: number }>(
    `select id, monthly_price, visits_per_month
       from public.site_plans p
      where p.site_id = $1 and ${inEffectOnSql('p', '$2::date')}`,
    [siteId, onDate],
  );
  return rows[0] ?? null;
}

/**
 * The visit a new ticket should attach to: the site's next scheduled one.
 *
 * A ticket has to end up on a visit, and asking a customer to pick one from a
 * list is a worse experience than defaulting to the next scheduled visit and
 * letting the office move it. The customer may still choose explicitly.
 */
export async function findNextScheduledVisit(
  sql: SqlExecutor,
  siteId: string,
  fromDate: IsoDate,
): Promise<{ id: string; scheduled_date: IsoDate } | null> {
  const rows = await sql.query<{ id: string; scheduled_date: IsoDate }>(
    `select id, scheduled_date
       from public.visits
      where site_id = $1
        and status = 'scheduled'
        and scheduled_date >= $2
        and deleted_at is null
      order by scheduled_date, scheduled_start_time
      limit 1`,
    [siteId, fromDate],
  );
  return rows[0] ?? null;
}

/** Employees who should be told about something happening at a site. */
export async function findNotifiableStaff(
  sql: SqlExecutor,
  siteId: string,
): Promise<{ id: string; role: string }[]> {
  return sql.query<{ id: string; role: string }>(
    `select distinct e.id, e.role::text as role
       from public.employees e
      where e.status = 'active'
        and e.deleted_at is null
        and (
          e.role in ('owner_admin', 'office_staff')
          or exists (
            select 1
              from public.visit_assignments va
              join public.visits v on v.id = va.visit_id
             where va.employee_id = e.id
               and v.site_id = $1
               and v.status = 'scheduled'
               and va.deleted_at is null
          )
        )`,
    [siteId],
  );
}

/** Customer users who should be told about something happening at a site. */
export async function findNotifiableCustomerUsers(
  sql: SqlExecutor,
  siteId: string,
): Promise<{ id: string; role: string }[]> {
  return sql.query<{ id: string; role: string }>(
    `select cu.id, cu.role::text as role
       from public.customer_users cu
       join public.sites s on s.customer_id = cu.customer_id
      where s.id = $1
        and cu.status = 'active'
        and cu.deleted_at is null
        and (
          cu.role = 'primary_account_owner'
          or exists (
            select 1 from public.customer_user_site_access a
             where a.customer_user_id = cu.id and a.site_id = s.id
          )
        )`,
    [siteId],
  );
}

/**
 * Whether a technician has any assignment at a site.
 *
 * This is what the matrix's "sites (R): technician ✔* (sites with a visit
 * assigned to them)" means as a concrete predicate. Assignment history counts,
 * not just today's work: a technician who worked a site last week should still
 * be able to open its details from a ticket they closed there.
 */
export async function isTechnicianAtSite(
  sql: SqlExecutor,
  siteId: string,
  employeeId: string,
): Promise<boolean> {
  const rows = await sql.query<{ exists: boolean }>(
    `select exists (
       select 1
         from public.visit_assignments va
         join public.visits v on v.id = va.visit_id
        where v.site_id = $1
          and va.employee_id = $2
          and va.deleted_at is null
          and v.deleted_at is null
     ) as exists`,
    [siteId, employeeId],
  );
  return rows[0]?.exists ?? false;
}
