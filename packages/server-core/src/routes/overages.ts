import {
  assessOverage,
  evaluateOverageTransition,
  impliedHourlyRate,
} from '@argaman/business-rules';
import type { TransitionActor } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type {
  BusinessEventType,
  MoneyString,
  OverageStatus,
  RequestContext,
  ResponseMeta,
  SiteId,
} from '@argaman/shared-types';
import {
  createOverageSchema,
  customerDecisionSchema,
  escalateToManualSchema,
  listOveragesQuerySchema,
  managementReviewSchema,
  manualApprovalSchema,
} from '@argaman/shared-validation';
import type {
  CreateOverageInput,
  CustomerDecisionInput,
  ListOveragesQuery,
  ManagementReviewInput,
  ManualApprovalInput,
} from '@argaman/shared-validation';
import type { z } from 'zod';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { AuditAction } from '../audit.ts';
import type { Database, SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { queueNotifications, recordBusinessEvent } from '../events.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import {
  findNotifiableCustomerUsers,
  isAssignedToVisit,
  isAttachedToTicket,
  loadTicket,
  loadVisit,
} from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Time overages: extra time beyond the plan, and who has to agree to it.
 *
 * The shape of this file follows one rule from STATE_MACHINES.md section 4 —
 * **no overage becomes a charge automatically**. There is no timeout that
 * approves, no threshold that waives review, and no path from "the customer
 * did not answer" to "the customer agreed". An unanswered digital request falls
 * back to a human decision, and every approved overage, by either route, still
 * passes management review before finance can touch it.
 *
 * The cost is the technician's estimate, submitted and never computed. No
 * hourly rate exists in the schema, and the rate recorded on an approval is
 * derived from the figure the customer actually saw — so the snapshot cannot
 * disagree with what was agreed.
 */

interface OverageRow {
  id: string;
  site_id: string;
  visit_id: string | null;
  ticket_id: string | null;
  sos_request_id: string | null;
  estimated_extra_minutes: number;
  estimated_extra_cost: string;
  status: OverageStatus;
  reason: string;
  tolerance_applied: boolean;
  emergency_proceed: boolean;
  created_by_employee_id: string;
  management_reviewed_by_employee_id: string | null;
  management_reviewed_at: Date | null;
  version: number;
  created_at: Date;
}

const OVERAGE_COLUMNS = `id, site_id, visit_id, ticket_id, sos_request_id,
        estimated_extra_minutes, estimated_extra_cost::text as estimated_extra_cost,
        status::text as status, reason, tolerance_applied, emergency_proceed,
        created_by_employee_id, management_reviewed_by_employee_id, management_reviewed_at,
        version, created_at`;

async function loadOverage(sql: SqlExecutor, id: string): Promise<OverageRow> {
  const rows = await sql.query<OverageRow>(
    `select ${OVERAGE_COLUMNS} from public.time_overages where id = $1`,
    [id],
  );
  const overage = rows[0];
  if (overage === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'החריגה לא נמצאה.');
  }
  return overage;
}

/**
 * Own-scope for an overage: the technician who raised it.
 *
 * The matrix gives a technician `own` on both read and create, and "own" here
 * means the work was theirs — which is the same person who is barred from
 * approving it.
 */
function isOwnOverage(context: RequestContext, overage: OverageRow): boolean {
  if (context.actor.kind === 'customer_user') {
    return context.tenant.siteIds.includes(overage.site_id as SiteId);
  }
  return overage.created_by_employee_id === context.actor.employeeId;
}

function transitionActor(context: RequestContext, overage: OverageRow): TransitionActor {
  return context.actor.kind === 'employee'
    ? {
        kind: 'employee',
        role: context.actor.role,
        isAssignedToRecord: isOwnOverage(context, overage),
      }
    : { kind: 'customer_user', role: context.actor.role };
}

/**
 * The site the work belongs to, resolved from whichever source was named, and
 * whether that work is the caller's own.
 *
 * "Own" is what the matrix's technician scope means here: attached to the
 * ticket through its visit, assigned to the visit, or handling the SOS request
 * — assigned, claimed or escalated to. The office and management hold the row
 * outright, so for them the answer does not matter.
 */
async function resolveSource(
  sql: SqlExecutor,
  context: RequestContext,
  body: CreateOverageInput,
): Promise<{ siteId: string; sourceType: string; sourceId: string; isOwnWork: boolean }> {
  const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;

  if (body.ticket_id != null) {
    const ticket = await loadTicket(sql, body.ticket_id);
    return {
      siteId: ticket.site_id,
      sourceType: 'ticket',
      sourceId: ticket.id,
      isOwnWork: employeeId !== null && (await isAttachedToTicket(sql, context, ticket)),
    };
  }
  if (body.visit_id != null) {
    const visit = await loadVisit(sql, body.visit_id);
    return {
      siteId: visit.site_id,
      sourceType: 'visit',
      sourceId: visit.id,
      isOwnWork: employeeId !== null && (await isAssignedToVisit(sql, visit.id, employeeId)),
    };
  }

  const rows = await sql.query<{
    id: string;
    site_id: string;
    assigned_employee_id: string | null;
    claimed_by_employee_id: string | null;
    escalated_to_employee_id: string | null;
  }>(
    `select id, site_id, assigned_employee_id, claimed_by_employee_id, escalated_to_employee_id
       from public.sos_requests where id = $1 and deleted_at is null`,
    [body.sos_request_id],
  );
  const sos = rows[0];
  if (sos === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'קריאת החירום לא נמצאה.');
  }
  return {
    siteId: sos.site_id,
    sourceType: 'sos_request',
    sourceId: sos.id,
    isOwnWork:
      employeeId !== null &&
      [sos.assigned_employee_id, sos.claimed_by_employee_id, sos.escalated_to_employee_id].includes(
        employeeId,
      ),
  };
}

export const createOverageRoute: RouteDefinition<CreateOverageInput, never> = {
  method: 'POST',
  pattern: '/overages',
  bodySchema: createOverageSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    const source = await resolveSource(database, context, body);
    const siteId = asBranded<SiteId>(source.siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'time_overages',
      action: 'create',
      siteId,
      // A technician raises one from their own work only — the matrix's note
      // on this row. It used to pass unconditionally, which let a technician
      // raise an overage on a colleague's job. The office and management hold
      // the row outright.
      ownership: { isOwnRecord: source.isOwnWork },
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }

    /*
     * The twenty-minute tolerance.
     *
     * Recorded rather than refused. Extra time inside the tolerance is not
     * billable and needs nobody's approval, but dropping the request would
     * hide a site that consistently runs over — which is exactly the pattern
     * management needs to see.
     */
    const assessment = assessOverage({
      plannedDurationMinutes: 0,
      actualDurationMinutes: body.estimated_extra_minutes,
    });

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.time_overages
           (visit_id, ticket_id, sos_request_id, site_id, estimated_extra_minutes,
            estimated_extra_cost, reason, tolerance_applied, emergency_proceed, status,
            created_by_employee_id, client_change_id)
         values ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9,
                 $10::public.overage_status, $11, $12)
         returning id`,
        [
          body.visit_id ?? null,
          body.ticket_id ?? null,
          body.sos_request_id ?? null,
          siteId,
          body.estimated_extra_minutes,
          body.estimated_extra_cost,
          body.reason,
          assessment.toleranceApplied,
          body.emergency_proceed,
          // Inside the tolerance there is nothing to approve, so it goes
          // straight to management as a record. Outside it, the customer is
          // asked first.
          assessment.toleranceApplied ? 'approved' : 'pending_customer_approval',
          context.actor.kind === 'employee' ? context.actor.employeeId : null,
          body.client_change_id ?? null,
        ],
      );

      const overageId = rows[0]!.id;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.OVERAGE_CREATED,
        entityType: 'time_overages',
        entityId: overageId,
        siteId,
        newValue: {
          source_type: source.sourceType,
          source_id: source.sourceId,
          estimated_extra_minutes: body.estimated_extra_minutes,
          estimated_extra_cost: body.estimated_extra_cost,
          tolerance_applied: assessment.toleranceApplied,
        },
      });

      if (!assessment.toleranceApplied) {
        const eventId = await recordBusinessEvent(tx, {
          type: 'overage_approval_needed',
          relatedEntityType: 'time_overages',
          relatedEntityId: overageId,
          siteId,
          payload: {
            estimated_extra_minutes: body.estimated_extra_minutes,
            estimated_extra_cost: body.estimated_extra_cost,
          },
        });

        // Only the account owner is asked: a site_employee cannot approve
        // spend, so notifying them would be asking for a decision they are not
        // allowed to make.
        const customerUsers = await findNotifiableCustomerUsers(tx, siteId);
        await queueNotifications(tx, {
          businessEventId: eventId,
          title: 'נדרש אישור לחריגת זמן',
          body: body.reason,
          recipients: customerUsers
            .filter((user) => user.role === 'primary_account_owner')
            .map((user) => ({
              type: 'customer_user' as const,
              id: user.id,
              channels: ['in_app' as const, 'push' as const, 'whatsapp' as const],
            })),
        });
      }

      return loadOverage(tx, overageId);
    });

    return { status: 201, body: success(serialiseOverage(created), meta) };
  },
};

/**
 * Moves an overage, and records who decided and at what rate.
 *
 * Every route below funnels here because they share the parts that must not
 * differ: the same state machine, the same optimistic concurrency, and the same
 * append-only approval record carrying the rate the decision was made at.
 */
async function decideOverage(
  args: { context: RequestContext; database: Database; meta: ResponseMeta },
  input: {
    overageId: string;
    to: OverageStatus;
    action: 'approve_customer' | 'approve_manual' | 'approve_management_review';
    note: string | null;
    expectedVersion: number | null;
    /** Written only for an actual approve/reject decision, not for a handover. */
    recordApproval: boolean;
  },
): Promise<{ status: number; body: unknown }> {
  const { context, database, meta } = args;
  const overage = await loadOverage(database, input.overageId);

  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'time_overages',
    action: input.action,
    siteId: asBranded<SiteId>(overage.site_id),
    ownership: { isOwnRecord: isOwnOverage(context, overage) },
  });

  if (input.expectedVersion !== null && overage.version !== input.expectedVersion) {
    throw new ApiError(
      API_ERROR_CODES.VERSION_CONFLICT,
      'החריגה עודכנה במקום אחר. רעננו ונסו שוב.',
      {
        current: serialiseOverage(overage),
      },
    );
  }

  const verdict = evaluateOverageTransition({
    from: overage.status,
    to: input.to,
    actor: transitionActor(context, overage),
  });

  if (!verdict.ok) {
    throw new ApiError(verdict.code, verdict.message, {
      ...(verdict.field ? { field: verdict.field } : {}),
    });
  }

  /*
   * The rate snapshot.
   *
   * Derived from the estimate the customer was actually shown, so it can never
   * disagree with the figure they agreed to. Storing a rate from elsewhere
   * would let a later price change rewrite what was decided.
   */
  const rate = impliedHourlyRate({
    estimatedExtraCost: asBranded<MoneyString>(overage.estimated_extra_cost),
    estimatedExtraMinutes: overage.estimated_extra_minutes,
  });

  const updated = await database.transaction(async (tx) => {
    const rows = await tx.query<{ id: string }>(
      `update public.time_overages
          set status = $2::public.overage_status,
              management_reviewed_by_employee_id = case
                when $2::text = 'management_reviewed' then $3::uuid
                else management_reviewed_by_employee_id
              end,
              management_reviewed_at = case
                when $2::text = 'management_reviewed' then now() else management_reviewed_at
              end
        where id = $1 and ($4::int is null or version = $4::int)
        returning id`,
      [
        overage.id,
        input.to,
        context.actor.kind === 'employee' ? context.actor.employeeId : null,
        input.expectedVersion,
      ],
    );

    if (rows[0] === undefined) {
      throw new ApiError(
        API_ERROR_CODES.VERSION_CONFLICT,
        'החריגה עודכנה במקום אחר. רעננו ונסו שוב.',
        { current: serialiseOverage(overage) },
      );
    }

    if (input.recordApproval) {
      await tx.query(
        `insert into public.overage_approvals
           (time_overage_id, approval_channel, approved_by_customer_user_id,
            approved_by_employee_id, decision, rate_at_time_of_approval, note)
         values ($1, $2::public.approval_channel, $3, $4, $5::public.approval_decision,
                 $6::numeric, $7)`,
        [
          overage.id,
          context.actor.kind === 'customer_user' ? 'customer_digital' : 'manual_by_staff',
          context.actor.kind === 'customer_user' ? context.actor.customerUserId : null,
          context.actor.kind === 'employee' ? context.actor.employeeId : null,
          input.to === 'approved' ? 'approved' : 'rejected',
          rate,
          input.note,
        ],
      );
    }

    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTION_BY_STATUS[input.to],
      entityType: 'time_overages',
      entityId: overage.id,
      siteId: asBranded<SiteId>(overage.site_id),
      previousValue: { status: overage.status },
      // The note travels with the decision (release gates, item 9): for a
      // fallback to manual approval and for the management review it is stored
      // nowhere else.
      newValue: { status: input.to, rate_at_time_of_approval: rate, note: input.note },
    });

    await recordBusinessEvent(tx, {
      type: BUSINESS_EVENT_BY_STATUS[input.to],
      relatedEntityType: 'time_overages',
      relatedEntityId: overage.id,
      siteId: asBranded<SiteId>(overage.site_id),
      payload: { from: overage.status, to: input.to },
    });

    return loadOverage(tx, overage.id);
  });

  return { status: 200, body: success(serialiseOverage(updated), meta) };
}

export const customerDecisionRoute: RouteDefinition<CustomerDecisionInput, never> = {
  method: 'POST',
  pattern: '/overages/:id/customer-decision',
  bodySchema: customerDecisionSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) =>
    decideOverage(
      { context, database, meta },
      {
        overageId: params['id']!,
        to: body.decision,
        action: 'approve_customer',
        note: body.note,
        expectedVersion: body.expected_version ?? null,
        recordApproval: true,
      },
    ),
};

export const manualApprovalRoute: RouteDefinition<ManualApprovalInput, never> = {
  method: 'POST',
  pattern: '/overages/:id/manual-approval',
  bodySchema: manualApprovalSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) =>
    decideOverage(
      { context, database, meta },
      {
        overageId: params['id']!,
        to: body.decision,
        action: 'approve_manual',
        // The note is mandatory on this route: a manual approval with no record
        // of how the answer arrived is indistinguishable from the office
        // deciding on the customer's behalf.
        note: body.note,
        expectedVersion: body.expected_version ?? null,
        recordApproval: true,
      },
    ),
};

/**
 * Hands an unanswered digital request to the manual track.
 *
 * A fallback to a human decision, never to an approval — which is why it
 * changes the status and writes no approval record.
 */
export const escalateToManualRoute: RouteDefinition<
  z.infer<typeof escalateToManualSchema>,
  never
> = {
  method: 'POST',
  pattern: '/overages/:id/manual-fallback',
  bodySchema: escalateToManualSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) =>
    decideOverage(
      { context, database, meta },
      {
        overageId: params['id']!,
        to: 'pending_manual_approval',
        action: 'approve_manual',
        note: body.note,
        expectedVersion: null,
        recordApproval: false,
      },
    ),
};

export const managementReviewRoute: RouteDefinition<ManagementReviewInput, never> = {
  method: 'POST',
  pattern: '/overages/:id/management-review',
  bodySchema: managementReviewSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) =>
    decideOverage(
      { context, database, meta },
      {
        overageId: params['id']!,
        to: 'management_reviewed',
        action: 'approve_management_review',
        note: body.note,
        expectedVersion: body.expected_version ?? null,
        // Management review is a gate, not a decision on the customer's
        // behalf, so it leaves no approval row.
        recordApproval: false,
      },
    ),
};

export const listOveragesRoute: RouteDefinition<never, ListOveragesQuery> = {
  method: 'GET',
  pattern: '/overages',
  querySchema: listOveragesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'time_overages',
      action: 'read',
      ...(query.site_id ? { siteId: asBranded<SiteId>(query.site_id) } : {}),
      ownership: { isOwnRecord: true },
    });

    const technicianId =
      context.actor.kind === 'employee' && context.actor.role === 'technician'
        ? context.actor.employeeId
        : null;

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<OverageRow>(
      `select ${OVERAGE_COLUMNS} from public.time_overages
        where ($1::uuid is null or site_id = $1::uuid)${demoFilter(context, 'time_overages')}
          and ($2::text is null or status::text = $2::text)
          and ($3::boolean is not true
               or status in ('pending_customer_approval', 'pending_manual_approval'))
          and ($4::boolean or site_id = any($5::uuid[]))
          -- A technician sees the overages they raised, and no others.
          and ($6::uuid is null or created_by_employee_id = $6::uuid)
          and ($7::timestamptz is null or (created_at, id) < ($7::timestamptz, $9::uuid))
        order by created_at desc, id desc
        limit $8`,
      [
        query.site_id ?? null,
        query.status ?? null,
        query.pending_only ?? null,
        context.tenant.allSites,
        context.tenant.allSites ? [] : context.tenant.siteIds,
        technicianId,
        cursor?.instant ?? null,
        query.limit,
        cursor?.id ?? null,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.time_overages', column: 'created_at' },
            last.id,
          )
        : null;

    const deciders = context.actor.kind === 'employee' ? await loadDeciders(database, rows) : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) => ({
            ...serialiseOverage(row),
            ...(deciders !== null
              ? (deciders.get(row.id) ?? {
                  decided_by_name: null,
                  decided_by_customer: null,
                  management_reviewed_by_name: null,
                })
              : {}),
          })),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const getOverageRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/overages/:id',
  handle: async ({ context, database, params, meta }) => {
    const overage = await loadOverage(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'time_overages',
      action: 'read',
      siteId: asBranded<SiteId>(overage.site_id),
      ownership: { isOwnRecord: isOwnOverage(context, overage) },
    });

    const approvals = await database.query<{
      approval_channel: string;
      decision: string;
      rate_at_time_of_approval: string;
      note: string | null;
      decided_at: Date;
    }>(
      `select approval_channel::text as approval_channel, decision::text as decision,
              rate_at_time_of_approval::text as rate_at_time_of_approval, note, decided_at
         from public.overage_approvals
        where time_overage_id = $1
        order by decided_at`,
      [overage.id],
    );

    return {
      status: 200,
      body: success(
        {
          ...serialiseOverage(overage),
          approvals: approvals.map((approval) => ({
            approval_channel: approval.approval_channel,
            decision: approval.decision,
            rate_at_time_of_approval: approval.rate_at_time_of_approval,
            note: approval.note,
            decided_at: toIsoString(approval.decided_at),
          })),
        },
        meta,
      ),
    };
  },
};

const AUDIT_ACTION_BY_STATUS: Readonly<Record<OverageStatus, AuditAction>> = {
  pending_customer_approval: AUDIT_ACTIONS.OVERAGE_CREATED,
  pending_manual_approval: AUDIT_ACTIONS.OVERAGE_CREATED,
  approved: AUDIT_ACTIONS.OVERAGE_APPROVED,
  rejected: AUDIT_ACTIONS.OVERAGE_REJECTED,
  management_reviewed: AUDIT_ACTIONS.OVERAGE_MANAGEMENT_REVIEWED,
};

const BUSINESS_EVENT_BY_STATUS: Readonly<Record<OverageStatus, BusinessEventType>> = {
  pending_customer_approval: 'overage_approval_needed',
  pending_manual_approval: 'overage_approval_needed',
  approved: 'overage_customer_decided',
  rejected: 'overage_customer_decided',
  management_reviewed: 'overage_management_reviewed',
};

/**
 * Who approved or rejected each overage, and who reviewed it for management —
 * the "אושר על ידי" column (owner instruction 7ג, 2026-09-24).
 *
 * The latest decision per overage, by name: the office member who recorded a
 * manual approval, or the customer who approved in the portal. One query for
 * the page, not one per row. Staff only: a customer's list does not name the
 * office's people.
 */
async function loadDeciders(
  sql: SqlExecutor,
  rows: readonly OverageRow[],
): Promise<
  Map<
    string,
    {
      decided_by_name: string | null;
      decided_by_customer: boolean | null;
      management_reviewed_by_name: string | null;
    }
  >
> {
  const result = new Map<
    string,
    {
      decided_by_name: string | null;
      decided_by_customer: boolean | null;
      management_reviewed_by_name: string | null;
    }
  >();
  if (rows.length === 0) return result;

  const decisions = await sql.query<{
    time_overage_id: string;
    name: string | null;
    by_customer: boolean;
  }>(
    `select distinct on (a.time_overage_id)
            a.time_overage_id,
            coalesce(e.full_name, cu.full_name) as name,
            a.approved_by_customer_user_id is not null as by_customer
       from public.overage_approvals a
       left join public.employees e on e.id = a.approved_by_employee_id
       left join public.customer_users cu on cu.id = a.approved_by_customer_user_id
      where a.time_overage_id = any($1::uuid[])
      order by a.time_overage_id, a.decided_at desc`,
    [rows.map((row) => row.id)],
  );
  const reviewerIds = rows
    .map((row) => row.management_reviewed_by_employee_id)
    .filter((id): id is string => id !== null);
  const reviewers =
    reviewerIds.length === 0
      ? []
      : await sql.query<{ id: string; full_name: string }>(
          `select id, full_name from public.employees where id = any($1::uuid[])`,
          [reviewerIds],
        );
  const reviewerName = new Map(reviewers.map((row) => [row.id, row.full_name]));
  const decisionOf = new Map(decisions.map((row) => [row.time_overage_id, row]));

  for (const row of rows) {
    const decision = decisionOf.get(row.id);
    result.set(row.id, {
      decided_by_name: decision?.name ?? null,
      decided_by_customer: decision === undefined ? null : decision.by_customer,
      management_reviewed_by_name:
        row.management_reviewed_by_employee_id === null
          ? null
          : (reviewerName.get(row.management_reviewed_by_employee_id) ?? null),
    });
  }
  return result;
}

function serialiseOverage(overage: OverageRow) {
  return {
    id: overage.id,
    site_id: overage.site_id,
    visit_id: overage.visit_id,
    ticket_id: overage.ticket_id,
    sos_request_id: overage.sos_request_id,
    estimated_extra_minutes: overage.estimated_extra_minutes,
    estimated_extra_cost: overage.estimated_extra_cost,
    status: overage.status,
    reason: overage.reason,
    tolerance_applied: overage.tolerance_applied,
    emergency_proceed: overage.emergency_proceed,
    created_by_employee_id: overage.created_by_employee_id,
    management_reviewed_at:
      overage.management_reviewed_at === null ? null : toIsoString(overage.management_reviewed_at),
    version: overage.version,
    created_at: toIsoString(overage.created_at),
  };
}

export const overageRoutes = [
  createOverageRoute,
  listOveragesRoute,
  getOverageRoute,
  customerDecisionRoute,
  manualApprovalRoute,
  escalateToManualRoute,
  managementReviewRoute,
];
