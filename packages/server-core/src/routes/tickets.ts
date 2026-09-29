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
  markTicketDemoSchema,
  setTicketTierSchema,
  updateTicketStatusSchema,
} from '@argaman/shared-validation';
import type {
  CancelTicketInput,
  CreateTicketInput,
  ListTicketsQuery,
  MarkTicketDemoInput,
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

    // Staff create on behalf of a customer, which is a different matrix row
    // from a customer creating their own.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: context.actor.kind === 'employee' ? 'create_on_behalf' : 'create',
      siteId,
    });

    const today = businessDate(context.now);
    // Planning against a tier is the office's and the technician's; a
    // customer's value is ignored (DECISIONS.md section 40).
    const tierId =
      context.actor.kind === 'employee'
        ? await activeTierId(database, body.maintenance_tier_id)
        : null;

    const ticket = await database.transaction(async (tx) => {
      const visitId = await resolveVisitForNewTicket(tx, {
        siteId,
        requestedVisitId: body.visit_id ?? null,
        today,
      });

      const status: TicketStatus = visitId === null ? 'open' : 'assigned_to_visit';

      // is_demo comes straight from the caller (default false): the Staging
      // E2E suites tag the tickets they open so the "הצג נתוני הדגמה" switch
      // hides them (round 2b item 10ז). Any authenticated creator may set it —
      // it only hides the new row behind the demo filter, never reveals
      // anything — and an explicit true survives the inherit trigger, which
      // only ever adds the flag.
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
          body.is_demo,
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
          `העבודה (${ticket.tier_name ?? 'לפי המחירון'}, בערך ${String(fit.estimate_minutes)} דקות) לא נכנסת במכסה שנשארה החודש (${String(Math.max(0, fit.remaining_minutes ?? 0))} דקות). נדרש אישור חריגה לפני תחילת העבודה.`,
          { current: { quota: fit } },
        );
      }
    }

    const updated = await database.transaction(async (tx) => {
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

      await writeTicketStatusHistory(tx, context, {
        ticketId: ticket.id,
        fromStatus: ticket.status,
        toStatus: body.status,
        note: body.note ?? null,
      });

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

/**
 * Marks an existing ticket as demonstration data (round 2b item 10ז).
 *
 * The Staging E2E job opens a handful of real-looking tickets through the
 * browser; where nothing could tag them at creation — a real customer signing
 * in to the real portal, whose site inherits nothing — the role smoke marks
 * them here afterwards, by their test-title pattern. Held by whoever may open
 * a ticket on a customer's behalf, the owner and the office (the matrix's
 * `tickets` create_on_behalf row). One direction only: the flag marks and
 * filters, never deletes, and nothing un-marks (DECISIONS.md section 42), so
 * the schema accepts only true — marking hides the ticket behind the viewer's
 * switch and reveals nothing.
 */
export const markTicketDemoRoute: RouteDefinition<MarkTicketDemoInput, never> = {
  method: 'PATCH',
  pattern: '/tickets/:id/demo',
  bodySchema: markTicketDemoSchema,
  idempotent: true,
  handle: async ({ context, database, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const siteId = asBranded<SiteId>(ticket.site_id);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: 'create_on_behalf',
      siteId,
    });

    await database.transaction(async (tx) => {
      const marked = await tx.query<{ id: string }>(
        `update public.tickets set is_demo = true where id = $1 and not is_demo returning id`,
        [ticket.id],
      );
      // Already demonstration data: nothing changed, so nothing is recorded.
      // The sweep in scripts/staging-smoke.mjs re-marks by title every run and
      // leans on this to keep the audit log quiet.
      if (marked[0] === undefined) return;

      // The ticket's EXISTING status-history rows keep is_demo = false:
      // ticket_status_history is append-only (forbid_update_and_delete), and
      // no list or counter reads it through the demo filter — it is only ever
      // shown inside a ticket opened by id, which DECISIONS.md section 42
      // deliberately leaves unfiltered. Rows written from here on inherit
      // the flag from the ticket, as everywhere else.
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.TICKET_MARKED_DEMO,
        entityType: 'tickets',
        entityId: ticket.id,
        siteId,
        previousValue: { is_demo: false },
        newValue: { is_demo: true },
      });
    });

    return { status: 200, body: success({ id: ticket.id, is_demo: true }, meta) };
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
  markTicketDemoRoute,
  cancelTicketRoute,
];
