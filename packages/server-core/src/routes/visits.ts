import { businessDate, evaluateVisitTransition } from '@argaman/business-rules';
import type { TransitionActor } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { IsoDate, RequestContext, SiteId } from '@argaman/shared-types';
import {
  assignVisitSchema,
  cancelVisitSchema,
  listVisitsQuerySchema,
  resolveVisitChangeRequestSchema,
  technicianDayQuerySchema,
  updateVisitStatusSchema,
} from '@argaman/shared-validation';
import type {
  AssignVisitInput,
  ListVisitsQuery,
  ResolveVisitChangeRequestInput,
  UpdateVisitStatusInput,
} from '@argaman/shared-validation';
import type { z } from 'zod';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { ApiError } from '../errors.ts';
import { queueNotifications, recordBusinessEvent } from '../events.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeCursor, encodeCursor } from '../pagination.ts';
import { isAssignedToVisit, loadVisit } from '../repositories.ts';
import type { VisitRecord } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';
import { maintenanceForVisits } from './maintenance-plans.ts';
import { carryTechnicianIncompleteTickets } from './tickets.ts';
import {
  isLatestResponseSql,
  isUnresolvedResponseSql,
  latestAnswerIsChangeRequestSql,
  loadCustomerResponses,
} from '../visit-responses.ts';

/**
 * Visit endpoints.
 *
 * The technician day view is the read the offline cache is built from, so it
 * returns everything a technician needs to work a day with no connectivity:
 * the visits, their site and address, and the tickets on each one.
 */

function transitionActor(context: RequestContext, isAssigned: boolean): TransitionActor {
  return context.actor.kind === 'employee'
    ? { kind: 'employee', role: context.actor.role, isAssignedToRecord: isAssigned }
    : { kind: 'customer_user', role: context.actor.role };
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$/;
const VISIT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where the next page of a visit list starts: the last row's date, start time
 * and id, the order the list is sorted in.
 *
 * Until 2026-09-27 this list had no cursor at all. It answered one page of at
 * most 200, ordered by date, with `next_cursor: null` — so a window holding
 * more than a page (a busy week at the scale PERFORMANCE.md section 6 plans
 * for is thousands of visits) was cut off with nothing to say so. A caller
 * that reads one page sees exactly what it saw before; one that follows
 * `next_cursor` now reaches the end. Anything malformed starts from the
 * beginning, like every other list.
 */
function decodeVisitCursor(
  cursor: string | null | undefined,
): { date: string; time: string; id: string } | null {
  const parts = decodeCursor(cursor, 3);
  if (parts === null) return null;
  const [date = '', time = '', id = ''] = parts;
  const valid = DATE_PATTERN.test(date) && TIME_PATTERN.test(time) && VISIT_ID_PATTERN.test(id);
  return valid ? { date, time, id } : null;
}

interface VisitListRow {
  id: string;
  site_id: string;
  site_name: string;
  site_address: string;
  scheduled_date: IsoDate;
  scheduled_start_time: string;
  planned_duration_minutes: number;
  status: string;
  version: number;
  actual_start_at: Date | null;
  actual_end_at: Date | null;
  cancelled_at?: Date | null;
  cancelled_reason?: string | null;
}

/**
 * A visit as the technician's day reads it: the site's contact person rides
 * along, so the day card can ring the branch on the way (owner instruction,
 * round 2a item 7, 2026-09-29). Kept to the day read, not every visit read.
 */
interface DayVisitRow extends VisitListRow {
  contact_name: string | null;
  contact_phone: string | null;
  owner_contact_name: string | null;
  owner_contact_phone: string | null;
}

interface DayTicketRow {
  id: string;
  visit_id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  version: number;
  has_after_photo: boolean;
  /** The visit the ticket was left unfinished on, when it was carried here. */
  carried_from_visit_id: string | null;
}

/**
 * The tickets on a set of visits, as the technician's screens need them.
 *
 * `has_after_photo` reports whether the attachment record exists, not whether
 * its bytes arrived: STATE_MACHINES.md section 1 requires the photo to close a
 * ticket, and OFFLINE_SYNC_SPEC.md section 6 has the image following the
 * status change through a separate queue. A technician who photographed the
 * work with no signal has satisfied the rule.
 */
const TICKETS_ON_VISITS_SQL = `
  select t.id, t.visit_id, t.title, t.description, t.status::text as status,
         t.priority::text as priority, t.version,
         exists (
           select 1 from public.ticket_attachments a
            where a.ticket_id = t.id and a.tag = 'after'
              and a.deleted_at is null and a.upload_status <> 'failed'
         ) as has_after_photo,
         -- "הועבר מביקור קודם" (round 2c part ד.6): the visit this ticket was
         -- left unfinished on, derived from its own status history. The
         -- carry-over writes its history row in the same transaction that
         -- completes the old visit, so that visit's actual_end_at IS the
         -- history row's changed_at (both are the transaction's now()) -- an
         -- office move made by hand matches no completed visit and stays null.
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
   where t.visit_id = any($1::uuid[])
     and t.deleted_at is null
     and t.status <> 'cancelled'
   order by t.priority desc, t.created_at`;

function serialiseDayTicket(ticket: DayTicketRow) {
  return {
    id: ticket.id,
    title: ticket.title,
    description: ticket.description,
    status: ticket.status,
    priority: ticket.priority,
    version: ticket.version,
    has_after_photo: ticket.has_after_photo,
    carried_from_visit_id: ticket.carried_from_visit_id,
  };
}

export const listVisitsRoute: RouteDefinition<never, ListVisitsQuery> = {
  method: 'GET',
  pattern: '/visits',
  querySchema: listVisitsQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'read',
      ...(query.site_id ? { siteId: asBranded<SiteId>(query.site_id) } : {}),
      ownership: { isOwnRecord: true },
    });

    // Staff only (round 2d item 1.2), like sites' plan_template_id: the
    // single-visit read hides assignment from customers, so the list filter
    // must not let a customer probe who is assigned where.
    if ((query.technician_id ?? null) !== null && context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }

    const cursor = decodeVisitCursor(query.cursor);
    const rows = await database.query<VisitListRow>(
      `select v.id, v.site_id, s.name as site_name, s.address as site_address,
              v.scheduled_date, v.scheduled_start_time, v.planned_duration_minutes,
              v.status::text as status, v.version, v.actual_start_at, v.actual_end_at
         from public.visits v
         join public.sites s on s.id = v.site_id
        where v.deleted_at is null${demoFilter(context, 'v')}
          and ($1::uuid is null or v.site_id = $1::uuid)
          and ($2::date is null or v.scheduled_date >= $2::date)
          and ($3::date is null or v.scheduled_date <= $3::date)
          and ($4::text is null or v.status::text = $4::text)
          and ($5::boolean or v.site_id = any($6::uuid[]))
          and (
            $7::uuid is null
            or exists (
              select 1 from public.visit_assignments va
               where va.visit_id = v.id and va.employee_id = $7::uuid and va.deleted_at is null
            )
          )
          and ($9::date is null
               or (v.scheduled_date, v.scheduled_start_time, v.id) > ($9::date, $10::time, $11::uuid))
          -- "בקשות לשינוי מועד" (round 2a item 8): a future scheduled visit
          -- whose customer's latest answer asks to move it.
          and ($12::boolean is not true or (
                v.status = 'scheduled' and v.scheduled_date >= $13::date
                and ${latestAnswerIsChangeRequestSql('v')}))
          -- The assigned-technician filter (round 2d item 1.2): only visits
          -- this employee actually holds a live assignment on. A technician's
          -- own scope ($7) still applies on top, so filtering on somebody
          -- else returns nothing rather than someone else's board.
          and (
            $14::uuid is null
            or exists (
              select 1 from public.visit_assignments vaf
               where vaf.visit_id = v.id and vaf.employee_id = $14::uuid and vaf.deleted_at is null
            )
          )
        order by v.scheduled_date, v.scheduled_start_time, v.id
        limit $8`,
      [
        query.site_id ?? null,
        query.from ?? null,
        query.to ?? null,
        query.status ?? null,
        context.tenant.allSites,
        context.tenant.allSites ? [] : context.tenant.siteIds,
        technicianScopeId(context),
        query.limit,
        cursor?.date ?? null,
        cursor?.time ?? null,
        cursor?.id ?? null,
        query.change_requested === true,
        businessDate(context.now),
        query.technician_id ?? null,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? encodeCursor(last.scheduled_date, last.scheduled_start_time, last.id)
        : null;

    // Every visit read carries the customer's latest answer (round 2a item 8).
    const responses = await loadCustomerResponses(
      database,
      rows.map((row) => row.id),
    );

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) => ({
            ...serialiseVisit(row),
            customer_response: responses.get(row.id) ?? null,
          })),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

/**
 * The technician's day, with everything the offline cache needs in one read.
 *
 * OFFLINE_SYNC_SPEC.md section 2 caches today plus the next two days, so this
 * endpoint returns nested tickets rather than making the app fetch each visit
 * separately: a device about to lose connectivity should need one round trip,
 * not one per visit.
 */
export const technicianDayRoute: RouteDefinition<
  never,
  z.infer<typeof technicianDayQuerySchema>
> = {
  method: 'GET',
  pattern: '/technicians/:id/day',
  querySchema: technicianDayQuerySchema,
  handle: async ({ context, database, params, query, meta }) => {
    const employeeId = params['id']!;

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.FORBIDDEN, 'אין לך הרשאה לצפות ביום עבודה של טכנאי.');
    }

    // A technician reads their own day and nobody else's. Management and the
    // office read anyone's, which is how dispatch works.
    const isSelf = context.actor.employeeId === employeeId;
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'read',
      ownership: { isOwnRecord: isSelf },
    });

    const visits = await database.query<DayVisitRow>(
      `select v.id, v.site_id, s.name as site_name, s.address as site_address,
              v.scheduled_date, v.scheduled_start_time, v.planned_duration_minutes,
              v.status::text as status, v.version, v.actual_start_at, v.actual_end_at,
              s.contact_name, s.contact_phone,
              c.owner_contact_name, c.owner_contact_phone
         from public.visits v
         join public.sites s on s.id = v.site_id
         join public.customers c on c.id = s.customer_id
         join public.visit_assignments va on va.visit_id = v.id
        where va.employee_id = $1
          and va.deleted_at is null
          and v.deleted_at is null
          and v.scheduled_date = $2::date
          and v.status <> 'cancelled'
        order by v.scheduled_start_time, v.id`,
      [employeeId, query.date],
    );

    const visitIds = visits.map((visit) => visit.id);
    const tickets =
      visitIds.length === 0
        ? []
        : await database.query<DayTicketRow>(TICKETS_ON_VISITS_SQL, [visitIds]);
    const responses = await loadCustomerResponses(database, visitIds);
    // The preventive-maintenance rows whose cycle reached each visit, and the
    // ones already marked on it (round 2d part 2) — in the same one read the
    // offline cache lives on, so the day's payload carries the whole section.
    const maintenance = await maintenanceForVisits(database, context, visits);

    return {
      status: 200,
      body: success(
        {
          date: query.date,
          visits: visits.map((visit) => ({
            ...serialiseVisit(visit),
            contact_name: visit.contact_name,
            contact_phone: visit.contact_phone,
            // The business owner, the fallback contact (finding 1): only the
            // owner of THIS visit's business, inside a day that is already
            // the technician's own - no other customer data widens.
            owner_contact_name: visit.owner_contact_name,
            owner_contact_phone: visit.owner_contact_phone,
            customer_response: responses.get(visit.id) ?? null,
            tickets: tickets
              .filter((ticket) => ticket.visit_id === visit.id)
              .map(serialiseDayTicket),
            maintenance_due: maintenance.get(visit.id)?.due ?? [],
            maintenance_done: maintenance.get(visit.id)?.done ?? [],
          })),
        },
        meta,
      ),
    };
  },
};

/**
 * One visit, with the work on it.
 *
 * The tickets come nested for the same reason they do in the day view: the
 * screen that shows a visit always shows its tickets, and two requests for one
 * screen is one more chance to be halfway through when the signal goes.
 *
 * Added under the additive rule in API_CONTRACTS.md section 7. Section 4 lists
 * the visit list and the technician day but no single-visit read, and a
 * technician arriving at a site has a visit id and nothing else.
 */
export const getVisitRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/visits/:id',
  handle: async ({ context, database, params, meta }) => {
    const visit = await loadVisit(database, params['id']!);
    const isAssigned =
      context.actor.kind === 'employee' &&
      (await isAssignedToVisit(database, visit.id, context.actor.employeeId));

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'read',
      siteId: asBranded<SiteId>(visit.site_id),
      // Customer users reach a visit through their tenant scope; the office and
      // management have full scope; a technician needs the assignment.
      ownership: { isOwnRecord: context.actor.kind === 'customer_user' || isAssigned },
    });

    const rows = await database.query<VisitListRow>(
      `select v.id, v.site_id, s.name as site_name, s.address as site_address,
              v.scheduled_date, v.scheduled_start_time, v.planned_duration_minutes,
              v.status::text as status, v.version, v.actual_start_at, v.actual_end_at,
              v.cancelled_at, v.cancelled_reason
         from public.visits v
         join public.sites s on s.id = v.site_id
        where v.id = $1`,
      [visit.id],
    );

    const tickets = await database.query<DayTicketRow>(TICKETS_ON_VISITS_SQL, [[visit.id]]);
    const responses = await loadCustomerResponses(database, [visit.id]);
    // What the plan asked of this visit and what was marked (round 2d part
    // 2): staff only — the owner and the office see which rows were included
    // and where they stand (decision 8), the technician sees their own visit,
    // and a customer's read carries none of it (an internal work instruction).
    const maintenance =
      context.actor.kind === 'employee'
        ? await maintenanceForVisits(database, context, [
            { id: visit.id, site_id: visit.site_id, scheduled_date: visit.scheduled_date },
          ])
        : null;

    // Who is going — staff only (round 2b item 10, additive rule §7): the
    // owner's screens dial the technician and offer assignment only to a
    // visit nobody holds. A customer's visit read carries no employee
    // identity, exactly as before.
    const assignments =
      context.actor.kind === 'employee'
        ? await database.query<{
            employee_id: string;
            full_name: string;
            phone: string | null;
            role_on_visit: string;
          }>(
            `select va.employee_id, e.full_name, e.phone,
                    va.role_on_visit::text as role_on_visit
               from public.visit_assignments va
               join public.employees e on e.id = va.employee_id
              where va.visit_id = $1 and va.deleted_at is null
              order by va.role_on_visit, e.full_name`,
            [visit.id],
          )
        : null;

    return {
      status: 200,
      body: success(
        {
          ...serialiseVisit(rows[0]!),
          customer_response: responses.get(visit.id) ?? null,
          // When and why it was cancelled — for staff. A customer sees the
          // visit was cancelled, not the office's reason.
          ...(context.actor.kind === 'employee'
            ? {
                cancelled_at: rows[0]!.cancelled_at?.toISOString() ?? null,
                cancelled_reason: rows[0]!.cancelled_reason ?? null,
                assignments: assignments ?? [],
                maintenance_due: maintenance?.get(visit.id)?.due ?? [],
                maintenance_done: maintenance?.get(visit.id)?.done ?? [],
              }
            : {}),
          all_tickets_terminal: visit.all_tickets_terminal,
          tickets: tickets.map(serialiseDayTicket),
        },
        meta,
      ),
    };
  },
};

export const assignVisitRoute: RouteDefinition<AssignVisitInput, never> = {
  method: 'POST',
  pattern: '/visits/:id/assign',
  bodySchema: assignVisitSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const visit = await loadVisit(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'assign',
      siteId: asBranded<SiteId>(visit.site_id),
    });

    const assigned = await database.transaction(async (tx) => {
      const employeeIds = body.assignments.map((assignment) => assignment.employee_id);

      const valid = await tx.query<{ id: string }>(
        `select id from public.employees
          where id = any($1::uuid[])
            and status = 'active'
            and deleted_at is null
            and role in ('technician', 'senior_technician')`,
        [employeeIds],
      );
      if (valid.length !== employeeIds.length) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'ניתן לשבץ רק טכנאים פעילים.', {
          field: 'assignments',
        });
      }

      const previous = await tx.query<{ employee_id: string }>(
        `select employee_id from public.visit_assignments
          where visit_id = $1 and deleted_at is null`,
        [visit.id],
      );

      // The request carries the full set, so removals are expressed by
      // absence. Soft-deleting rather than deleting keeps the history of who
      // was once on the job.
      await tx.query(
        `update public.visit_assignments
            set deleted_at = now()
          where visit_id = $1 and deleted_at is null and employee_id <> all($2::uuid[])`,
        [visit.id, employeeIds],
      );

      for (const assignment of body.assignments) {
        await tx.query(
          `insert into public.visit_assignments
             (visit_id, employee_id, role_on_visit, assigned_by_employee_id)
           values ($1, $2, $3, $4)
           on conflict (visit_id, employee_id) do update
             set role_on_visit = excluded.role_on_visit,
                 assigned_by_employee_id = excluded.assigned_by_employee_id,
                 assigned_at = now(),
                 deleted_at = null`,
          [
            visit.id,
            assignment.employee_id,
            assignment.role_on_visit,
            context.actor.kind === 'employee' ? context.actor.employeeId : null,
          ],
        );
      }

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.VISIT_ASSIGNED,
        entityType: 'visits',
        entityId: visit.id,
        siteId: asBranded<SiteId>(visit.site_id),
        previousValue: { employee_ids: previous.map((row) => row.employee_id) },
        newValue: { employee_ids: employeeIds },
      });

      const eventId = await recordBusinessEvent(tx, {
        type: 'visit_scheduled',
        relatedEntityType: 'visits',
        relatedEntityId: visit.id,
        siteId: asBranded<SiteId>(visit.site_id),
        payload: { employee_ids: employeeIds, scheduled_date: visit.scheduled_date },
      });

      await queueNotifications(tx, {
        businessEventId: eventId,
        title: 'שובצת לביקור',
        body: `ביקור בתאריך ${visit.scheduled_date}`,
        recipients: employeeIds.map((id) => ({
          type: 'employee' as const,
          id,
          channels: ['in_app' as const],
        })),
      });

      return employeeIds;
    });

    return {
      status: 200,
      body: success({ visit_id: visit.id, employee_ids: assigned }, meta),
    };
  },
};

export const updateVisitStatusRoute: RouteDefinition<UpdateVisitStatusInput, never> = {
  method: 'PATCH',
  pattern: '/visits/:id/status',
  bodySchema: updateVisitStatusSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const visit = await loadVisit(database, params['id']!);
    const isAssigned =
      context.actor.kind === 'employee' &&
      (await isAssignedToVisit(database, visit.id, context.actor.employeeId));

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: body.status === 'cancelled' ? 'cancel' : 'update_status',
      siteId: asBranded<SiteId>(visit.site_id),
      ownership: { isOwnRecord: isAssigned },
    });

    // Version first, then legality — see the note on the ticket route.
    if (body.expected_version != null && visit.version !== body.expected_version) {
      throw new ApiError(
        API_ERROR_CODES.VERSION_CONFLICT,
        'הביקור עודכן במקום אחר. רעננו ונסו שוב.',
        {
          current: {
            id: visit.id,
            site_id: visit.site_id,
            status: visit.status,
            version: visit.version,
            scheduled_date: visit.scheduled_date,
          },
          cause: `expected version ${String(body.expected_version)}, server has ${String(visit.version)}`,
        },
      );
    }

    const verdict = evaluateVisitTransition({
      from: visit.status,
      to: body.status,
      actor: transitionActor(context, isAssigned),
      scheduledDate: visit.scheduled_date,
      allTicketsTerminal: visit.all_tickets_terminal,
      now: context.now,
    });

    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message, {
        ...(verdict.field ? { field: verdict.field } : {}),
      });
    }

    const updated = await database.transaction(async (tx) => {
      const rows = await tx.query<VisitRecord>(
        `update public.visits
            set status = $2::public.visit_status,
                actual_start_at = case
                  when $2::text = 'in_progress' and actual_start_at is null then now()
                  else actual_start_at
                end,
                actual_end_at = case when $2::text = 'completed' then now() else actual_end_at end,
                cancelled_at = case when $2::text = 'cancelled' then now() else cancelled_at end,
                -- The reason the office gave. It used to be accepted and
                -- thrown away (F-02, 2026-09-24); it is kept now.
                cancelled_reason = case when $2::text = 'cancelled' then $4 else cancelled_reason end
          where id = $1
            and deleted_at is null
            and ($3::int is null or version = $3::int)
          returning id, site_id, site_plan_id, scheduled_date, scheduled_start_time,
                    planned_duration_minutes, status, version, actual_start_at, actual_end_at,
                    true as all_tickets_terminal`,
        [
          visit.id,
          body.status,
          body.expected_version ?? null,
          body.status === 'cancelled' ? (body.reason ?? null) : null,
        ],
      );

      const row = rows[0];
      if (row === undefined) {
        // Reached only when another request committed between the check
        // above and this statement.
        throw new ApiError(
          API_ERROR_CODES.VERSION_CONFLICT,
          'הביקור עודכן במקום אחר. רעננו ונסו שוב.',
          {
            current: {
              id: visit.id,
              site_id: visit.site_id,
              status: visit.status,
              version: visit.version,
              scheduled_date: visit.scheduled_date,
            },
          },
        );
      }

      await writeAuditEntry(tx, context, {
        action:
          body.status === 'cancelled'
            ? AUDIT_ACTIONS.VISIT_CANCELLED
            : AUDIT_ACTIONS.VISIT_STATUS_CHANGED,
        entityType: 'visits',
        entityId: visit.id,
        siteId: asBranded<SiteId>(visit.site_id),
        previousValue: { status: visit.status },
        newValue:
          body.status === 'cancelled'
            ? { status: body.status, reason: body.reason ?? null }
            : { status: body.status },
      });

      await recordBusinessEvent(tx, {
        type: body.status === 'cancelled' ? 'visit_cancelled' : 'visit_completed',
        relatedEntityType: 'visits',
        relatedEntityId: visit.id,
        siteId: asBranded<SiteId>(visit.site_id),
        payload: { from: visit.status, to: body.status },
      });

      // A completed visit hands the technician's unfinished tickets to the
      // site's next scheduled visit (round 2c part ד.6) — same transaction,
      // system-judged transition, history and audit as usual. No future
      // visit, and the office-decision flow stays exactly as it was.
      if (body.status === 'completed') {
        await carryTechnicianIncompleteTickets(tx, context, {
          visitId: visit.id,
          siteId: visit.site_id,
          today: businessDate(context.now),
        });
      }

      return row;
    });

    return {
      status: 200,
      body: success(
        {
          id: updated.id,
          site_id: updated.site_id,
          status: updated.status,
          version: updated.version,
        },
        meta,
      ),
    };
  },
};

export const cancelVisitRoute: RouteDefinition<z.infer<typeof cancelVisitSchema>, never> = {
  method: 'POST',
  pattern: '/visits/:id/cancel',
  bodySchema: cancelVisitSchema,
  idempotent: true,
  handle: async (args) =>
    updateVisitStatusRoute.handle({
      ...args,
      body: {
        status: 'cancelled',
        reason: args.body.reason ?? null,
        expected_version: null,
        client_change_id: args.body.client_change_id ?? null,
      },
    }),
};

/**
 * "טופל" on a customer's change request (owner instruction, round 2b item 8).
 *
 * The customer's answers are frozen append-only, so "handled" is not a column
 * on the answer: it is the office's own append-only fact
 * (`visit_change_request_resolutions`) — who marked it, when, and an optional
 * note the portal shows the customer. A request counts as resolved when a
 * resolution is newer than the visit's latest request_change answer, so a new
 * request after a resolution stands open again with nothing edited in place.
 *
 * Resolving moves no visit: the office may have called the customer, moved
 * the visit through its own routes, or agreed to leave it — this records only
 * that the request was answered, which is what takes it off the owner's and
 * the office's lists.
 */
export const resolveVisitChangeRequestRoute: RouteDefinition<
  ResolveVisitChangeRequestInput,
  never
> = {
  method: 'POST',
  pattern: '/visits/:id/change-request/resolve',
  bodySchema: resolveVisitChangeRequestSchema,
  // The office's mark is a record the customer is shown; a double click must
  // not be two.
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const visit = await loadVisit(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'resolve_change',
      siteId: asBranded<SiteId>(visit.site_id),
    });

    const created = await database.transaction(async (tx) => {
      // Decided inside the transaction, against the answer it resolves: a
      // request already handled, confirmed since, or never made is a refusal,
      // not a second row.
      const open = await tx.query<{ id: string }>(
        `select r.id
           from public.visit_customer_responses r
          where r.visit_id = $1
            and r.action = 'request_change'
            and ${isLatestResponseSql('r')}
            and ${isUnresolvedResponseSql('r')}`,
        [visit.id],
      );
      if (open[0] === undefined) {
        throw new ApiError(
          API_ERROR_CODES.INVALID_STATUS_TRANSITION,
          'אין בביקור הזה בקשה פתוחה לשינוי מועד.',
        );
      }

      const rows = await tx.query<{
        id: string;
        resolved_at: Date;
        resolution_note: string | null;
        resolved_by_name: string;
      }>(
        `with inserted as (
           insert into public.visit_change_request_resolutions
             (visit_id, site_id, resolved_by_employee_id, resolution_note)
           values ($1, $2, $3, $4)
           returning id, created_at, resolution_note, resolved_by_employee_id
         )
         select i.id, i.created_at as resolved_at, i.resolution_note, e.full_name as resolved_by_name
           from inserted i
           join public.employees e on e.id = i.resolved_by_employee_id`,
        [
          visit.id,
          visit.site_id,
          context.actor.kind === 'employee' ? context.actor.employeeId : null,
          body.note ?? null,
        ],
      );
      const row = rows[0]!;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.VISIT_CHANGE_REQUEST_RESOLVED,
        entityType: 'visits',
        entityId: visit.id,
        siteId: asBranded<SiteId>(visit.site_id),
        newValue: {
          resolution_id: row.id,
          response_id: open[0].id,
          note: row.resolution_note,
        },
      });

      return row;
    });

    return {
      status: 201,
      body: success(
        {
          id: created.id,
          visit_id: visit.id,
          resolved_at: created.resolved_at.toISOString(),
          resolved_by_name: created.resolved_by_name,
          note: created.resolution_note,
        },
        meta,
      ),
    };
  },
};

function technicianScopeId(context: RequestContext): string | null {
  return context.actor.kind === 'employee' && context.actor.role === 'technician'
    ? context.actor.employeeId
    : null;
}

function serialiseVisit(visit: VisitListRow) {
  return {
    id: visit.id,
    site_id: visit.site_id,
    site_name: visit.site_name,
    site_address: visit.site_address,
    scheduled_date: visit.scheduled_date,
    scheduled_start_time: visit.scheduled_start_time,
    planned_duration_minutes: visit.planned_duration_minutes,
    status: visit.status,
    version: visit.version,
    actual_start_at: visit.actual_start_at?.toISOString() ?? null,
    actual_end_at: visit.actual_end_at?.toISOString() ?? null,
  };
}

export const visitRoutes = [
  listVisitsRoute,
  getVisitRoute,
  technicianDayRoute,
  assignVisitRoute,
  updateVisitStatusRoute,
  cancelVisitRoute,
  resolveVisitChangeRequestRoute,
];
