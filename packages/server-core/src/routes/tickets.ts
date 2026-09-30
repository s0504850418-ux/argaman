import { businessDate, evaluateTicketTransition } from '@argaman/business-rules';
import { TIER_GAP_FLAG_RATIO } from '@argaman/shared-types';
import type { TransitionActor } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type {
  BusinessEventType,
  IsoDate,
  RequestContext,
  SiteId,
  TicketStatus,
} from '@argaman/shared-types';
import {
  cancelTicketSchema,
  createTicketSchema,
  listTicketsQuerySchema,
  setTicketTierSchema,
  updateTicketStatusSchema,
} from '@argaman/shared-validation';
import type {
  CancelTicketInput,
  CreateTicketInput,
  ListTicketsQuery,
  SetTicketTierInput,
  UpdateTicketStatusInput,
} from '@argaman/shared-validation';

import { assertAuthorized, checkAuthorization } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry, writeTicketStatusHistory } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { queueNotifications, recordBusinessEvent } from '../events.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import {
  findNextScheduledVisit,
  findNotifiableCustomerUsers,
  findNotifiableStaff,
  isAttachedToTicket,
  loadSite,
  loadTicket,
  loadVisit,
  ticketCatalogColumns,
} from '../repositories.ts';
import { ticketQuotaFit } from '../quota-ledger.ts';
import type { TicketRecord } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The ticket endpoints: the spine of the first vertical slice.
 *
 * A customer opens a ticket, the office sees it and links it to a visit, the
 * technician works it and closes it with a photo, and the customer sees the
 * result. Every step here is real — real rows, real transitions, real audit
 * entries — because a slice that stops short of the database proves nothing
 * about whether the pieces fit.
 */

function transitionActor(context: RequestContext, isAttached: boolean): TransitionActor {
  return context.actor.kind === 'employee'
    ? { kind: 'employee', role: context.actor.role, isAssignedToRecord: isAttached }
    : { kind: 'customer_user', role: context.actor.role };
}

export const createTicketRoute: RouteDefinition<CreateTicketInput, never> = {
  method: 'POST',
  pattern: '/tickets',
  bodySchema: createTicketSchema,
  // Creating a ticket is business-critical, and the double-click that creates
  // two of them is exactly what section 5 of the contract exists to prevent.
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    const siteId = asBranded<SiteId>(body.site_id);
    await loadSite(database, siteId);

    /*
     * A technician's create is own-scope (owner instruction, round 2c part
     * ד.6): they may open a ticket only for the site of a visit assigned to
     * them that is running right now, and the ticket lands on that visit.
     * "Own" is computed here — the visit, not the record, because the record
     * does not exist yet — and fed to the same own-scope check every other
     * technician grant goes through.
     */
    const fieldActor =
      context.actor.kind === 'employee' &&
      (context.actor.role === 'technician' || context.actor.role === 'senior_technician')
        ? context.actor
        : null;
    const isFieldRole = fieldActor !== null;
    const ownRunningVisit =
      fieldActor === null
        ? null
        : await findOwnInProgressVisit(database, siteId, fieldActor.employeeId);

    // Staff create on behalf of a customer, which is a different matrix row
    // from a customer creating their own.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: context.actor.kind === 'employee' ? 'create_on_behalf' : 'create',
      siteId,
      ...(isFieldRole ? { ownership: { isOwnRecord: ownRunningVisit !== null } } : {}),
    });

    // A technician cannot aim the new ticket at some other visit: the one they
    // are standing on is the only one their grant covers.
    if (isFieldRole && body.visit_id != null && body.visit_id !== ownRunningVisit!.id) {
      throw new ApiError(API_ERROR_CODES.FORBIDDEN, 'אין לך הרשאה לבצע פעולה זו.', {
        cause: 'a technician may attach a new ticket only to their own visit in progress',
      });
    }

    const today = businessDate(context.now);
    // Planning against a tier is the office's and the technician's; a
    // customer's value is ignored (DECISIONS.md section 40).
    const tierId =
      context.actor.kind === 'employee'
        ? await activeTierId(database, body.maintenance_tier_id)
        : null;

    const ticket = await database.transaction(async (tx) => {
      const visitId = isFieldRole
        ? ownRunningVisit!.id
        : await resolveVisitForNewTicket(tx, {
            siteId,
            requestedVisitId: body.visit_id ?? null,
            today,
          });

      const status: TicketStatus = visitId === null ? 'open' : 'assigned_to_visit';

      // is_demo is honoured for STAFF callers only (default false): the
      // Staging E2E role smoke tags the tickets it opens so the "הצג נתוני
      // הדגמה" switch hides them (round 2b item 10ז). A customer's body may
      // not set it — a field the portal form never shows is ignored (the
      // mass-assignment contract in direct-access-and-escalation.test.ts):
      // a customer marking their own ticket "demo" would hide a real request
      // from a staff list whose switch is off. The portal-created E2E ticket
      // is swept by CI's own database session instead. An explicit true
      // survives the inherit trigger, which only ever adds the flag.
      const rows = await tx.query<TicketRecord>(
        `insert into public.tickets
           (site_id, visit_id, title, description, priority, estimated_minutes, status,
            created_by_type, created_by_customer_user_id, created_by_employee_id,
            client_change_id, maintenance_tier_id, is_demo)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         returning id, site_id, visit_id, title, description, status, priority, version,
                   created_by_customer_user_id, created_by_employee_id, incomplete_reason,
                   created_at,
                   (select scheduled_date from public.visits where id = tickets.visit_id)
                     as visit_scheduled_date,
                   (select scheduled_start_time from public.visits where id = tickets.visit_id)
                     as visit_scheduled_start_time,
                   ${ticketCatalogColumns('tickets')}`,
        [
          siteId,
          visitId,
          body.title,
          body.description,
          body.priority,
          body.estimated_minutes ?? null,
          status,
          context.actor.kind,
          context.actor.kind === 'customer_user' ? context.actor.customerUserId : null,
          context.actor.kind === 'employee' ? context.actor.employeeId : null,
          body.client_change_id ?? null,
          tierId,
          context.actor.kind === 'employee' ? body.is_demo : false,
        ],
      );

      const created = rows[0]!;

      await writeTicketStatusHistory(tx, context, {
        ticketId: created.id,
        fromStatus: null,
        toStatus: status,
        note: visitId === null ? 'נוצרה ללא ביקור משויך' : null,
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.TICKET_CREATED,
        entityType: 'tickets',
        entityId: created.id,
        siteId,
        newValue: { title: created.title, status, visit_id: visitId },
      });

      const eventId = await recordBusinessEvent(tx, {
        type: 'ticket_created',
        relatedEntityType: 'tickets',
        relatedEntityId: created.id,
        siteId,
        payload: { title: created.title, priority: created.priority },
      });

      const staff = await findNotifiableStaff(tx, siteId);
      await queueNotifications(tx, {
        businessEventId: eventId,
        title: 'נפתחה קריאה חדשה',
        body: created.title,
        recipients: staff.map((employee) => ({
          type: 'employee' as const,
          id: employee.id,
          channels: ['in_app' as const],
        })),
      });

      return created;
    });

    return { status: 201, body: success(serialiseTicket(ticket), meta) };
  },
};

/**
 * Picks the visit a new ticket attaches to.
 *
 * A ticket must end up on a visit, but the customer should not have to choose
 * one, so it defaults to the site's next scheduled visit. When the customer
 * does choose, the choice is checked against the site: accepting a visit id
 * from the request without that check would let a caller attach their ticket
 * to another customer's visit.
 */
async function resolveVisitForNewTicket(
  sql: SqlExecutor,
  input: { siteId: SiteId; requestedVisitId: string | null; today: IsoDate },
): Promise<string | null> {
  if (input.requestedVisitId !== null) {
    const visit = await loadVisit(sql, input.requestedVisitId);
    if (visit.site_id !== input.siteId) {
      throw new ApiError(API_ERROR_CODES.CROSS_TENANT_ACCESS_DENIED, 'הביקור המבוקש לא נמצא.');
    }
    if (visit.status === 'completed' || visit.status === 'cancelled') {
      // New work cannot be attached to a visit that is already finished.
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'לא ניתן לשייך קריאה לביקור שהסתיים.', {
        field: 'visit_id',
      });
    }
    return visit.id;
  }

  const next = await findNextScheduledVisit(sql, input.siteId, input.today);
  return next?.id ?? null;
}

/**
 * The visit a technician's own ticket may attach to: one at this site,
 * assigned to them, currently in progress. Their own-scope create (round 2c
 * part ד.6) exists exactly while such a visit does.
 */
async function findOwnInProgressVisit(
  sql: SqlExecutor,
  siteId: SiteId,
  employeeId: string,
): Promise<{ id: string } | null> {
  const rows = await sql.query<{ id: string }>(
    `select v.id
       from public.visits v
       join public.visit_assignments va on va.visit_id = v.id
      where v.site_id = $1
        and v.status = 'in_progress'
        and v.deleted_at is null
        and va.employee_id = $2
        and va.deleted_at is null
      order by v.scheduled_date desc, v.scheduled_start_time desc
      limit 1`,
    [siteId, employeeId],
  );
  return rows[0] ?? null;
}

/**
 * A completed visit hands the technician's unfinished tickets forward (owner
 * instruction, round 2c part ד.6 continuation).
 *
 * Called by the visit status route inside the same transaction that completes
 * the visit. Every ticket of that visit still `incomplete` whose creator is a
 * technician or senior technician moves to the site's next scheduled visit —
 * back to `assigned_to_visit`, keeping `incomplete_reason` (the technician's
 * note) — judged by the shared transition machinery as a **system** actor:
 * `incomplete -> assigned_to_visit` is management's move for a person, and
 * this is not a person deciding but the flow the owner decided once. History
 * and audit are written as for any status change. With no future scheduled
 * visit the ticket stays exactly where today's office-decision flow has it;
 * an office- or customer-created incomplete ticket is never touched.
 *
 * Idempotent by construction on top of the route's idempotency: a completed
 * visit cannot complete again, and a ticket moved once is no longer
 * `incomplete` on this visit.
 */
export async function carryTechnicianIncompleteTickets(
  tx: SqlExecutor,
  context: RequestContext,
  input: { visitId: string; siteId: string; today: IsoDate },
): Promise<number> {
  const candidates = await tx.query<TicketRecord>(
    `select t.id, t.site_id, t.visit_id, t.title, t.description, t.status, t.priority,
            t.version, t.created_by_customer_user_id, t.created_by_employee_id,
            t.incomplete_reason, t.created_at,
            null::date as visit_scheduled_date,
            null::time as visit_scheduled_start_time,
            false as has_after_photo,
            ${ticketCatalogColumns('t')}
       from public.tickets t
       join public.employees e on e.id = t.created_by_employee_id
      where t.visit_id = $1
        and t.deleted_at is null
        and t.status = 'incomplete'
        and e.role in ('technician', 'senior_technician')
      order by t.created_at`,
    [input.visitId],
  );
  if (candidates.length === 0) return 0;

  const next = await findNextScheduledVisit(tx, input.siteId, input.today);
  if (next === null) return 0;

  let carried = 0;
  for (const ticket of candidates) {
    const verdict = evaluateTicketTransition({
      from: ticket.status,
      to: 'assigned_to_visit',
      actor: { kind: 'system' },
      hasAfterPhoto: ticket.has_after_photo,
      incompleteReason: ticket.incomplete_reason,
      visitDate: ticket.visit_scheduled_date,
      targetVisitId: next.id,
      now: context.now,
    });
    // Unreachable while the machine allows incomplete -> assigned_to_visit
    // for the system; checked so a future rule change fails loudly here
    // rather than writing a transition the machine no longer has.
    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message);
    }

    await tx.query(
      `update public.tickets
          set status = 'assigned_to_visit',
              visit_id = $2
        where id = $1 and deleted_at is null`,
      [ticket.id, next.id],
    );

    await writeTicketStatusHistory(tx, context, {
      ticketId: ticket.id,
      fromStatus: ticket.status,
      toStatus: 'assigned_to_visit',
      // The technician's own note stays on the ticket (incomplete_reason);
      // this line says why the ticket moved without anyone touching it.
      note: 'הועברה אוטומטית לביקור הבא עם סגירת הביקור',
    });

    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTIONS.TICKET_STATUS_CHANGED,
      entityType: 'tickets',
      entityId: ticket.id,
      siteId: asBranded<SiteId>(ticket.site_id),
      previousValue: { status: ticket.status, visit_id: input.visitId },
      newValue: {
        status: 'assigned_to_visit',
        visit_id: next.id,
        carried_from_visit_id: input.visitId,
        incomplete_reason: ticket.incomplete_reason,
      },
    });

    await recordBusinessEvent(tx, {
      type: 'ticket_assigned_to_visit',
      relatedEntityType: 'tickets',
      relatedEntityId: ticket.id,
      siteId: asBranded<SiteId>(ticket.site_id),
      payload: {
        from: ticket.status,
        to: 'assigned_to_visit',
        carried_from_visit_id: input.visitId,
      },
    });

    carried += 1;
  }
  return carried;
}

export const updateTicketStatusRoute: RouteDefinition<UpdateTicketStatusInput, never> = {
  method: 'PATCH',
  pattern: '/tickets/:id/status',
  bodySchema: updateTicketStatusSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const isAttached = await isAttachedToTicket(database, context, ticket);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: body.status === 'cancelled' ? 'cancel' : 'update_status',
      siteId: asBranded<SiteId>(ticket.site_id),
      ownership: { isOwnRecord: isAttached },
    });

    /*
     * The version check runs before the transition is judged.
     *
     * OFFLINE_SYNC_SPEC.md §4 compares the submitted base version first, and §5
     * makes the reason concrete: if the office cancelled this ticket while the
     * technician was offline, their queued "done" is not an illegal transition
     * they got wrong — it is a conflict with something that happened without
     * them. Judging legality first would tell them their own change was
     * invalid, which is both untrue and unhelpful.
     *
     * The current server state travels with the refusal, so a device that has
     * been offline learns what it lost to without a second round trip on the
     * connection that just failed.
     */
    if (body.expected_version != null && ticket.version !== body.expected_version) {
      throw new ApiError(
        API_ERROR_CODES.VERSION_CONFLICT,
        'הקריאה עודכנה במקום אחר. רעננו ונסו שוב.',
        {
          current: serialiseTicket(ticket),
          cause: `expected version ${String(body.expected_version)}, server has ${String(ticket.version)}`,
        },
      );
    }

    const targetVisitId = body.visit_id ?? ticket.visit_id;

    const verdict = evaluateTicketTransition({
      from: ticket.status,
      to: body.status,
      actor: transitionActor(context, isAttached),
      hasAfterPhoto: ticket.has_after_photo,
      // A written summary closes a ticket as well as a photo does (owner
      // decision 2026-09-30, round 2c part ד.7): the note on this very
      // transition is the closure evidence the rule accepts.
      hasClosureNote: (body.note ?? '').trim() !== '',
      incompleteReason: body.incomplete_reason ?? null,
      visitDate: ticket.visit_scheduled_date,
      targetVisitId,
      now: context.now,
    });

    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message, {
        ...(verdict.field ? { field: verdict.field } : {}),
      });
    }

    /*
     * Approval before the work (DECISIONS.md section 40): work planned against
     * a tier whose hour does not fit in what is left of the month's quota may
     * not start until an overage for it is approved — or was proceeded on in
     * an emergency, which still goes to management review.
     */
    if (body.status === 'in_progress' && ticket.tier_quota_hours !== null) {
      const fit = await ticketQuotaFit(database, ticket, ticket.tier_quota_hours, context.now);
      if (fit.approval_required) {
        throw new ApiError(
          API_ERROR_CODES.QUOTA_APPROVAL_REQUIRED,
          `העבודה (${ticket.tier_name ?? 'לפי המחירון'}, בערך ${String(fit.estimate_minutes)} דקות) לא נכנסת בשעות שנשארו במסלול החודש (${String(Math.max(0, fit.remaining_minutes ?? 0))} דקות). נדרש אישור הלקוח לזמן נוסף לפני תחילת העבודה.`,
          { current: { quota: fit } },
        );
      }
    }

    const updated = await database.transaction(async (tx) => {
      /*
       * History first, update second — deliberately, since round 2c part ד.7.
       *
       * The history table is append-only and the whole transaction commits or
       * rolls back as one, so the order of the two writes inside it is an
       * implementation detail — except to the database backstop: the BEFORE
       * UPDATE trigger `enforce_ticket_completion_photo` accepts a close whose
       * evidence is a note by looking for this transaction's history row
       * (`to_status = 'done'`, non-empty note). Written after the update, the
       * note would not exist yet when the trigger runs, and a legal note-only
       * close would be refused at the database. A failed update below takes
       * the history row down with it in the rollback.
       */
      await writeTicketStatusHistory(tx, context, {
        ticketId: ticket.id,
        fromStatus: ticket.status,
        toStatus: body.status,
        note: body.note ?? null,
      });

      const rows = await tx.query<TicketRecord>(
        `update public.tickets
            -- Every use of $2 is cast explicitly: assigning it to an enum
            -- column and comparing it to a text literal in the same statement
            -- leaves Postgres unable to deduce one type for the parameter.
            set status = $2::public.ticket_status,
                visit_id = coalesce($3::uuid, visit_id),
                incomplete_reason = case
                  when $2::text = 'incomplete' then $4::text else incomplete_reason
                end,
                cancelled_at = case when $2::text = 'cancelled' then now() else cancelled_at end,
                cancelled_by_customer_user_id = case
                  when $2::text = 'cancelled' then $5::uuid else cancelled_by_customer_user_id
                end
          where id = $1
            and deleted_at is null
            -- Optimistic concurrency: an offline change carries the version it
            -- was made against, and a mismatch is a conflict rather than a
            -- silent overwrite (OFFLINE_SYNC_SPEC.md section 5).
            and ($6::int is null or version = $6::int)
          returning id, site_id, visit_id, title, description, status, priority, version,
                    created_by_customer_user_id, created_by_employee_id, incomplete_reason,
                    created_at,
                    (select scheduled_date from public.visits where id = tickets.visit_id)
                      as visit_scheduled_date,
                    (select scheduled_start_time from public.visits where id = tickets.visit_id)
                      as visit_scheduled_start_time,
                    ${ticketCatalogColumns('tickets')}`,
        [
          ticket.id,
          body.status,
          body.visit_id ?? null,
          body.incomplete_reason ?? null,
          context.actor.kind === 'customer_user' ? context.actor.customerUserId : null,
          body.expected_version ?? null,
        ],
      );

      const row = rows[0];
      if (row === undefined) {
        // Reached only when another request committed between the check
        // above and this statement.
        throw new ApiError(
          API_ERROR_CODES.VERSION_CONFLICT,
          'הקריאה עודכנה במקום אחר. רעננו ונסו שוב.',
          {
            current: serialiseTicket(ticket),
            cause: `expected version ${String(body.expected_version)} for ticket ${ticket.id}`,
          },
        );
      }

      await writeAuditEntry(tx, context, {
        action:
          body.status === 'cancelled'
            ? AUDIT_ACTIONS.TICKET_CANCELLED
            : AUDIT_ACTIONS.TICKET_STATUS_CHANGED,
        entityType: 'tickets',
        entityId: ticket.id,
        siteId: asBranded<SiteId>(ticket.site_id),
        previousValue: { status: ticket.status },
        newValue: { status: body.status, incomplete_reason: body.incomplete_reason ?? null },
      });

      const eventId = await recordBusinessEvent(tx, {
        type: BUSINESS_EVENT_BY_STATUS[body.status],
        relatedEntityType: 'tickets',
        relatedEntityId: ticket.id,
        siteId: asBranded<SiteId>(ticket.site_id),
        payload: { from: ticket.status, to: body.status },
      });

      // The customer is told when their request reaches a terminal state; the
      // intermediate steps are noise to them.
      if (body.status === 'done' || body.status === 'incomplete' || body.status === 'cancelled') {
        const customerUsers = await findNotifiableCustomerUsers(tx, ticket.site_id);
        await queueNotifications(tx, {
          businessEventId: eventId,
          title: NOTIFICATION_TITLE_BY_STATUS[body.status],
          body: ticket.title,
          recipients: customerUsers.map((user) => ({
            type: 'customer_user' as const,
            id: user.id,
            channels: ['in_app' as const],
          })),
        });
      }

      return row;
    });

    return { status: 200, body: success(serialiseTicket(updated), meta) };
  },
};

export const cancelTicketRoute: RouteDefinition<CancelTicketInput, never> = {
  method: 'POST',
  pattern: '/tickets/:id/cancel',
  bodySchema: cancelTicketSchema,
  idempotent: true,
  handle: async (args) =>
    updateTicketStatusRoute.handle({
      ...args,
      body: {
        status: 'cancelled',
        incomplete_reason: null,
        visit_id: null,
        note: args.body.reason,
        expected_version: null,
        client_change_id: args.body.client_change_id ?? null,
      },
    }),
};

export const listTicketsRoute: RouteDefinition<never, ListTicketsQuery> = {
  method: 'GET',
  pattern: '/tickets',
  querySchema: listTicketsQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: 'read',
      ...(query.site_id ? { siteId: asBranded<SiteId>(query.site_id) } : {}),
      // A list is scoped by the WHERE clause below rather than by ownership of
      // one record, so own-scope roles pass the check and get a narrowed set.
      ownership: { isOwnRecord: true },
    });

    // Staff only (round 2d item 1.2): who is assigned to a visit is staff
    // information, so a customer must not be able to probe it by filtering.
    if ((query.technician_id ?? null) !== null && context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<TicketRecord & { total_count: string }>(
      `select t.id, t.site_id, t.visit_id, t.title, t.description, t.status, t.priority,
              t.version, t.created_by_customer_user_id, t.created_by_employee_id,
              t.incomplete_reason, t.created_at,
              v.scheduled_date as visit_scheduled_date,
              v.scheduled_start_time as visit_scheduled_start_time,
              false as has_after_photo,
              ${ticketCatalogColumns('t')}
         from public.tickets t
         left join public.visits v on v.id = t.visit_id
        where t.deleted_at is null${demoFilter(context, 't')}
          and ($1::uuid is null or t.site_id = $1::uuid)
          and ($2::uuid is null or t.visit_id = $2::uuid)
          and ($3::text is null or t.status::text = $3::text)
          -- Tenant scope. A customer user sees their accessible sites; a
          -- technician sees sites they are assigned to; other staff see all.
          and (
            $4::boolean
            or ($5::uuid[] is not null and t.site_id = any($5::uuid[]))
          )
          and (
            $6::uuid is null
            or exists (
              select 1
                from public.visit_assignments va
               where va.visit_id = t.visit_id
                 and va.employee_id = $6::uuid
                 and va.deleted_at is null
            )
          )
          -- The assigned-technician filter (round 2d item 1.2): only tickets
          -- riding a visit this employee holds a live assignment on. The
          -- technician's own scope ($6) still applies on top.
          and (
            $10::uuid is null
            or exists (
              select 1
                from public.visit_assignments vaf
               where vaf.visit_id = t.visit_id
                 and vaf.employee_id = $10::uuid
                 and vaf.deleted_at is null
            )
          )
          -- Descending order, so the next page is everything older than the
          -- cursor. A tie on created_at is broken by id, matching the sort.
          and ($7::timestamptz is null or (t.created_at, t.id) < ($7::timestamptz, $9::uuid))
        order by t.created_at desc, t.id desc
        limit $8`,
      [
        query.site_id ?? null,
        query.visit_id ?? null,
        query.status ?? null,
        context.tenant.allSites,
        context.tenant.allSites ? null : context.tenant.siteIds,
        context.actor.kind === 'employee' && context.actor.role === 'technician'
          ? context.actor.employeeId
          : null,
        cursor?.instant ?? null,
        query.limit,
        cursor?.id ?? null,
        query.technician_id ?? null,
      ],
    );

    const nextCursor =
      rows.length === query.limit
        ? await nextInstantCursor(
            database,
            { table: 'public.tickets', column: 'created_at' },
            rows[rows.length - 1]!.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) =>
            serialiseTicket(row, context.actor.kind === 'employee' ? 'staff' : 'customer'),
          ),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const getTicketRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/tickets/:id',
  handle: async ({ context, database, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const isAttached = await isAttachedToTicket(database, context, ticket);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: 'read',
      siteId: asBranded<SiteId>(ticket.site_id),
      ownership: { isOwnRecord: isAttached },
    });

    // The quota is the plan's balance: shown to whoever may read the plan
    // (the office, management, the account owner) and to the technician
    // working the ticket, who needs to know before starting.
    const readsQuota =
      checkAuthorization({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'site_plans',
        action: 'read',
        siteId: asBranded<SiteId>(ticket.site_id),
      }).allowed ||
      (context.actor.kind === 'employee' && isAttached);
    const quota =
      readsQuota && ticket.tier_quota_hours !== null
        ? await ticketQuotaFit(database, ticket, ticket.tier_quota_hours, context.now)
        : null;

    return {
      status: 200,
      body: success(
        {
          ...serialiseTicket(ticket, context.actor.kind === 'employee' ? 'staff' : 'customer'),
          quota,
        },
        meta,
      ),
    };
  },
};

/** A tier id that exists and is active, or null. */
async function activeTierId(
  sql: SqlExecutor,
  tierId: string | null | undefined,
): Promise<string | null> {
  if (tierId == null) return null;
  const rows = await sql.query<{ id: string }>(
    `select id from public.maintenance_rate_tiers where id = $1 and is_active`,
    [tierId],
  );
  if (rows[0] === undefined) {
    throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'התעריף אינו במחירון.', {
      field: 'maintenance_tier_id',
    });
  }
  return rows[0].id;
}

/**
 * Plans a ticket against a catalog tier (DECISIONS.md section 40).
 *
 * The office plans (`tickets` create_on_behalf, as it opens tickets for a
 * customer); the technician working the ticket may set it on site
 * (`tickets` update_status on their own). The tier is an estimate; what the
 * work actually took is what leaves the quota.
 */
export const setTicketTierRoute: RouteDefinition<SetTicketTierInput, never> = {
  method: 'PATCH',
  pattern: '/tickets/:id/tier',
  bodySchema: setTicketTierSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const isAttached = await isAttachedToTicket(database, context, ticket);
    const siteId = asBranded<SiteId>(ticket.site_id);

    const plans = checkAuthorization({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: 'create_on_behalf',
      siteId,
    });
    if (!plans.allowed) {
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'tickets',
        action: 'update_status',
        siteId,
        ownership: { isOwnRecord: isAttached },
      });
    }
    if (
      ticket.status === 'done' ||
      ticket.status === 'incomplete' ||
      ticket.status === 'cancelled'
    ) {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'הקריאה כבר נסגרה; התעריף שלה נשאר כפי שהיה.',
      );
    }

    const tierId = await activeTierId(database, body.maintenance_tier_id);

    const updated = await database.transaction(async (tx) => {
      await tx.query(`update public.tickets set maintenance_tier_id = $2 where id = $1`, [
        ticket.id,
        tierId,
      ]);
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.TICKET_TIER_SET,
        entityType: 'tickets',
        entityId: ticket.id,
        siteId,
        previousValue: { maintenance_tier_id: ticket.maintenance_tier_id },
        newValue: { maintenance_tier_id: tierId },
      });
      return loadTicket(tx, ticket.id);
    });

    return { status: 200, body: success(serialiseTicket(updated), meta) };
  },
};

const BUSINESS_EVENT_BY_STATUS: Readonly<Record<TicketStatus, BusinessEventType>> = {
  open: 'ticket_created',
  assigned_to_visit: 'ticket_assigned_to_visit',
  // A ticket moving into work is not a customer-facing event of its own; the
  // technician being on the way is announced separately.
  in_progress: 'ticket_assigned_to_visit',
  done: 'ticket_completed',
  incomplete: 'ticket_incomplete',
  cancelled: 'ticket_cancelled',
};

const NOTIFICATION_TITLE_BY_STATUS: Readonly<Record<TicketStatus, string>> = {
  open: 'עדכון בקריאה',
  assigned_to_visit: 'עדכון בקריאה',
  in_progress: 'עדכון בקריאה',
  done: 'הקריאה הושלמה',
  incomplete: 'הקריאה לא הושלמה',
  cancelled: 'הקריאה בוטלה',
};

/**
 * Whether the actual time differs from the tier's hour by more than the
 * threshold (DECISIONS.md section 40). Null while either side is unknown.
 */
export function tierGap(ticket: Pick<TicketRecord, 'tier_quota_hours' | 'actual_minutes'>): {
  percent: number;
  flagged: boolean;
} | null {
  if (ticket.tier_quota_hours === null || ticket.actual_minutes === null) return null;
  const [whole, fraction = '0'] = ticket.tier_quota_hours.split('.');
  const estimate = Math.round(
    ((Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2))) * 60) / 100,
  );
  if (estimate === 0) return null;
  const ratio = (ticket.actual_minutes - estimate) / estimate;
  return { percent: Math.round(ratio * 100), flagged: Math.abs(ratio) > TIER_GAP_FLAG_RATIO };
}

function serialiseTicket(ticket: TicketRecord, audience: 'staff' | 'customer' = 'staff') {
  const gap = tierGap(ticket);
  return {
    id: ticket.id,
    site_id: ticket.site_id,
    visit_id: ticket.visit_id,
    title: ticket.title,
    description: ticket.description,
    status: ticket.status,
    priority: ticket.priority,
    version: ticket.version,
    incomplete_reason: ticket.incomplete_reason,
    /*
     * The visit's date and time travel with the ticket.
     *
     * The cancellation window is measured from the visit date, so a client
     * that has a ticket but not its visit cannot tell whether the customer may
     * still cancel — and making it fetch the site's visits to find one date is
     * a request that grows with the site's history.
     */
    visit_scheduled_date: ticket.visit_scheduled_date,
    visit_scheduled_start_time: ticket.visit_scheduled_start_time,
    created_at: toIsoString(ticket.created_at),
    /** DECISIONS.md section 40: the tier (an estimate) and the time the work actually took. */
    maintenance_tier:
      ticket.maintenance_tier_id === null
        ? null
        : {
            id: ticket.maintenance_tier_id,
            code: ticket.tier_code,
            name: ticket.tier_name,
            quota_hours: ticket.tier_quota_hours,
          },
    actual_minutes: ticket.actual_minutes,
    // Where unfinished work came from (round 2c part D.6) — the technician's
    // "הועבר מביקור קודם" tag; internal history, not a customer's concern.
    carried_from_visit_id: audience === 'staff' ? ticket.carried_from_visit_id : null,
    // Flagged to management; not a customer's concern.
    tier_gap_percent: audience === 'staff' ? (gap?.percent ?? null) : null,
    tier_gap_flagged: audience === 'staff' ? (gap?.flagged ?? false) : false,
  };
}

export const ticketRoutes = [
  createTicketRoute,
  listTicketsRoute,
  getTicketRoute,
  updateTicketStatusRoute,
  setTicketTierRoute,
  cancelTicketRoute,
];
