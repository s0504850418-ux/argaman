import { asBranded, API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import {
  customerSurchargeDecisionSchema,
  listSurchargesQuerySchema,
  quotaQuerySchema,
  recordSurchargeDecisionSchema,
  requestSurchargeSchema,
} from '@argaman/shared-validation';
import type {
  CustomerSurchargeDecisionInput,
  ListSurchargesQuery,
  QuotaQuery,
  RecordSurchargeDecisionInput,
  RequestSurchargeInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { Database, SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { queueNotifications, recordBusinessEvent } from '../events.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeSingleCursor, encodeCursor, toIsoString } from '../pagination.ts';
import { periodStartOf, quotaLedgerFor } from '../quota-ledger.ts';
import {
  isAssignedToVisit,
  isAttachedToTicket,
  loadSite,
  loadTicket,
  loadVisit,
} from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The maintenance catalog at work — stage 2 (DECISIONS.md section 40).
 *
 * **The quota ledger** is the plan's balance, so it is read under
 * \`site_plans\` (R): management, the office and the account owner.
 *
 * **A surcharge** ("פתיחת סתימת צנרת", 400 before VAT) is a spend the customer
 * approves before the work, exactly as an overage is; it rides the matrix
 * rows that already govern that act, and no row is added:
 *
 *   * proposing one — \`time_overages\` (C): the office, management, and a
 *     technician on their own ticket, visit or call;
 *   * the customer deciding in the app — \`time_overages\` (approve_customer):
 *     the account owner, never a site employee;
 *   * the office recording a decision given by telephone, WhatsApp, e-mail or
 *     in person — \`time_overages\` (approve_manual), with the name of the
 *     person who decided and the channel;
 *   * reading — \`time_overages\` (R).
 *
 * The database refuses an approved status without who, when and how, and a
 * surcharge charge for an application that is not approved: no recorded
 * approval, no charge.
 */

export const siteQuotaRoute: RouteDefinition<never, QuotaQuery> = {
  method: 'GET',
  pattern: '/sites/:id/quota',
  querySchema: quotaQuerySchema,
  handle: async ({ context, database, params, query, meta }) => {
    const site = await loadSite(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_plans',
      action: 'read',
      siteId: asBranded<SiteId>(site.id),
    });
    const period = query.period ?? periodStartOf(context.now);
    const ledger = await quotaLedgerFor(database, site.id, period as never);
    return { status: 200, body: success(ledger, meta) };
  },
};

interface SurchargeRow {
  id: string;
  site_id: string;
  site_name: string;
  surcharge_id: string;
  ticket_id: string | null;
  visit_id: string | null;
  sos_request_id: string | null;
  name: string;
  amount: string;
  status: string;
  note: string | null;
  requested_by_employee_id: string;
  requested_by_name: string | null;
  requested_at: Date;
  decided_at: Date | null;
  approval_channel: string | null;
  approved_by_customer_user_id: string | null;
  decided_by_name: string | null;
  recorded_by_employee_id: string | null;
  recorded_by_name: string | null;
  decline_reason: string | null;
  charge_id: string | null;
}

const SURCHARGE_COLUMNS = `a.id, a.site_id, s.name as site_name, a.surcharge_id, a.ticket_id, a.visit_id,
       a.sos_request_id, a.name, a.amount::text as amount, a.status, a.note,
       a.requested_by_employee_id,
       (select e.full_name from public.employees e where e.id = a.requested_by_employee_id) as requested_by_name,
       a.requested_at, a.decided_at, a.approval_channel, a.approved_by_customer_user_id,
       coalesce(
         (select cu.full_name from public.customer_users cu where cu.id = a.approved_by_customer_user_id),
         a.approver_name
       ) as decided_by_name,
       a.recorded_by_employee_id,
       (select e.full_name from public.employees e where e.id = a.recorded_by_employee_id) as recorded_by_name,
       a.decline_reason,
       (select c.id from public.charges c
         where c.charge_type = 'surcharge' and c.source_id = a.id and c.replaces_charge_id is null) as charge_id`;

async function loadSurcharge(sql: SqlExecutor, id: string): Promise<SurchargeRow> {
  const rows = await sql.query<SurchargeRow>(
    `select ${SURCHARGE_COLUMNS}
       from public.surcharge_applications a
       join public.sites s on s.id = a.site_id
      where a.id = $1`,
    [id],
  );
  const row = rows[0];
  if (row === undefined) throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'התוספת לא נמצאה.');
  return row;
}

function serialiseSurcharge(row: SurchargeRow) {
  return {
    id: row.id,
    site_id: row.site_id,
    site_name: row.site_name,
    surcharge_id: row.surcharge_id,
    ticket_id: row.ticket_id,
    visit_id: row.visit_id,
    sos_request_id: row.sos_request_id,
    name: row.name,
    /** Before VAT; the charge adds VAT on top. */
    amount: row.amount,
    status: row.status,
    note: row.note,
    requested_by_name: row.requested_by_name,
    requested_at: toIsoString(row.requested_at),
    decided_at: row.decided_at === null ? null : toIsoString(row.decided_at),
    approval_channel: row.approval_channel,
    decided_by_name: row.decided_by_name,
    recorded_by_name: row.recorded_by_name,
    decline_reason: row.decline_reason,
    charge_id: row.charge_id,
  };
}

/** The work a surcharge is applied to: its site, and whether the caller is on it. */
async function resolveWork(
  sql: SqlExecutor,
  context: RequestContext,
  body: {
    ticket_id?: string | null | undefined;
    visit_id?: string | null | undefined;
    sos_request_id?: string | null | undefined;
  },
): Promise<{ siteId: string; attached: boolean }> {
  if (body.ticket_id != null) {
    const ticket = await loadTicket(sql, body.ticket_id);
    return { siteId: ticket.site_id, attached: await isAttachedToTicket(sql, context, ticket) };
  }
  if (body.visit_id != null) {
    const visit = await loadVisit(sql, body.visit_id);
    const attached =
      context.actor.kind === 'employee' &&
      (await isAssignedToVisit(sql, visit.id, context.actor.employeeId));
    return { siteId: visit.site_id, attached };
  }
  const rows = await sql.query<{
    site_id: string;
    assigned_employee_id: string | null;
    claimed_by_employee_id: string | null;
    escalated_to_employee_id: string | null;
  }>(
    `select site_id, assigned_employee_id, claimed_by_employee_id, escalated_to_employee_id
       from public.sos_requests where id = $1 and deleted_at is null`,
    [body.sos_request_id],
  );
  const call = rows[0];
  if (call === undefined) throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'קריאת החירום לא נמצאה.');
  const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;
  return {
    siteId: call.site_id,
    attached:
      employeeId !== null &&
      [
        call.assigned_employee_id,
        call.claimed_by_employee_id,
        call.escalated_to_employee_id,
      ].includes(employeeId),
  };
}

export const listSurchargesRoute: RouteDefinition<never, ListSurchargesQuery> = {
  method: 'GET',
  pattern: '/surcharge-applications',
  querySchema: listSurchargesQuerySchema,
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

    const rows = await database.query<SurchargeRow>(
      `select ${SURCHARGE_COLUMNS}
         from public.surcharge_applications a
         join public.sites s on s.id = a.site_id
        where ($1::uuid is null or a.site_id = $1::uuid)${demoFilter(context, 'a')}
          and ($2::uuid is null or a.ticket_id = $2::uuid)
          and ($3::uuid is null or a.visit_id = $3::uuid)
          and ($4::uuid is null or a.sos_request_id = $4::uuid)
          and ($5::text is null or a.status = $5::text)
          and ($6::boolean or a.site_id = any($7::uuid[]))
          -- A technician sees the surcharges they proposed.
          and ($8::uuid is null or a.requested_by_employee_id = $8::uuid)
          and ($9::timestamptz is null or a.requested_at < $9::timestamptz)
        order by a.requested_at desc, a.id desc
        limit $10`,
      [
        query.site_id ?? null,
        query.ticket_id ?? null,
        query.visit_id ?? null,
        query.sos_request_id ?? null,
        query.status ?? null,
        context.tenant.allSites,
        context.tenant.allSites ? [] : context.tenant.siteIds,
        technicianId,
        decodeSingleCursor(query.cursor),
        query.limit,
      ],
    );
    const last = rows[rows.length - 1];
    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseSurcharge) },
        meta: {
          ...meta,
          next_cursor:
            rows.length === query.limit && last !== undefined
              ? encodeCursor(toIsoString(last.requested_at))
              : null,
        },
      },
    };
  },
};

export const requestSurchargeRoute: RouteDefinition<RequestSurchargeInput, never> = {
  method: 'POST',
  pattern: '/surcharge-applications',
  bodySchema: requestSurchargeSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    const work = await resolveWork(database, context, body);
    const siteId = asBranded<SiteId>(work.siteId);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'time_overages',
      action: 'create',
      siteId,
      ownership: { isOwnRecord: work.attached },
    });
    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'תוספת מוצעת על ידי צוות ארגמן.');
    }
    const employeeId = context.actor.employeeId;

    const catalog = await database.query<{ name: string; amount: string }>(
      `select name, amount::text as amount from public.maintenance_surcharges
        where id = $1 and is_active`,
      [body.surcharge_id],
    );
    const line = catalog[0];
    if (line === undefined) {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'התוספת אינה במחירון.', {
        field: 'surcharge_id',
      });
    }

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.surcharge_applications
           (site_id, surcharge_id, ticket_id, visit_id, sos_request_id, name, amount, note,
            requested_by_employee_id, client_change_id)
         values ($1, $2, $3, $4, $5, $6, $7::numeric, $8, $9, $10)
         returning id`,
        [
          work.siteId,
          body.surcharge_id,
          body.ticket_id ?? null,
          body.visit_id ?? null,
          body.sos_request_id ?? null,
          line.name,
          line.amount,
          body.note,
          employeeId,
          body.client_change_id ?? null,
        ],
      );
      const id = rows[0]!.id;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SURCHARGE_REQUESTED,
        entityType: 'surcharge_applications',
        entityId: id,
        siteId,
        newValue: { name: line.name, amount: line.amount, status: 'pending_approval' },
      });

      const eventId = await recordBusinessEvent(tx, {
        type: 'surcharge_approval_needed',
        relatedEntityType: 'surcharge_applications',
        relatedEntityId: id,
        siteId,
        payload: { name: line.name, amount: line.amount },
      });

      // The account owner decides spend; they are told in the app.
      const owners = await tx.query<{ id: string }>(
        `select cu.id from public.customer_users cu
           join public.sites s on s.customer_id = cu.customer_id
          where s.id = $1 and cu.role = 'primary_account_owner'
            and cu.status = 'active' and cu.deleted_at is null`,
        [work.siteId],
      );
      await queueNotifications(tx, {
        businessEventId: eventId,
        title: 'תוספת ממתינה לאישורך',
        body: `${line.name}: ${line.amount} ₪ לפני מע"מ. העבודה תתבצע רק לאחר אישור.`,
        recipients: owners.map((owner) => ({
          type: 'customer_user' as const,
          id: owner.id,
          channels: ['in_app' as const],
        })),
      });

      return loadSurcharge(tx, id);
    });

    return { status: 201, body: success(serialiseSurcharge(created), meta) };
  },
};

async function decide(
  database: Database,
  context: RequestContext,
  row: SurchargeRow,
  decision: {
    status: 'approved' | 'declined';
    channel: string;
    customerUserId: string | null;
    approverName: string | null;
    recordedByEmployeeId: string | null;
    reason: string | null;
  },
): Promise<SurchargeRow> {
  return database.transaction(async (tx) => {
    const updated = await tx.query<{ id: string }>(
      `update public.surcharge_applications
          set status = $2, decided_at = now(), approval_channel = $3,
              approved_by_customer_user_id = $4, approver_name = $5,
              recorded_by_employee_id = $6, decline_reason = $7
        where id = $1 and status = 'pending_approval'
        returning id`,
      [
        row.id,
        decision.status,
        decision.channel,
        decision.customerUserId,
        decision.approverName,
        decision.recordedByEmployeeId,
        decision.status === 'declined' ? decision.reason : null,
      ],
    );
    if (updated[0] === undefined) {
      throw new ApiError(API_ERROR_CODES.INVALID_STATUS_TRANSITION, 'כבר התקבלה החלטה על התוספת.');
    }
    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTIONS.SURCHARGE_DECIDED,
      entityType: 'surcharge_applications',
      entityId: row.id,
      siteId: asBranded<SiteId>(row.site_id),
      previousValue: { status: row.status },
      newValue: {
        status: decision.status,
        approval_channel: decision.channel,
        approver_name: decision.approverName,
        reason: decision.reason,
      },
    });
    await recordBusinessEvent(tx, {
      type: 'surcharge_decided',
      relatedEntityType: 'surcharge_applications',
      relatedEntityId: row.id,
      siteId: asBranded<SiteId>(row.site_id),
      payload: { status: decision.status, channel: decision.channel },
    });
    return loadSurcharge(tx, row.id);
  });
}

/** The account owner approves or declines in the app. */
export const customerSurchargeDecisionRoute: RouteDefinition<
  CustomerSurchargeDecisionInput,
  never
> = {
  method: 'POST',
  pattern: '/surcharge-applications/:id/customer-decision',
  bodySchema: customerSurchargeDecisionSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const row = await loadSurcharge(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'time_overages',
      action: 'approve_customer',
      siteId: asBranded<SiteId>(row.site_id),
    });
    if (context.actor.kind !== 'customer_user') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אישור באפליקציה הוא של הלקוח.');
    }
    const decided = await decide(database, context, row, {
      status: body.decision,
      channel: 'in_app',
      customerUserId: context.actor.customerUserId,
      approverName: null,
      recordedByEmployeeId: null,
      reason: body.reason,
    });
    return { status: 200, body: success(serialiseSurcharge(decided), meta) };
  },
};

/** The office records a decision the customer gave by phone, WhatsApp, e-mail or in person. */
export const recordSurchargeDecisionRoute: RouteDefinition<RecordSurchargeDecisionInput, never> = {
  method: 'POST',
  pattern: '/surcharge-applications/:id/record-decision',
  bodySchema: recordSurchargeDecisionSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const row = await loadSurcharge(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'time_overages',
      action: 'approve_manual',
      siteId: asBranded<SiteId>(row.site_id),
    });
    const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;
    const decided = await decide(database, context, row, {
      status: body.decision,
      channel: body.channel,
      customerUserId: null,
      approverName: body.approver_name,
      recordedByEmployeeId: employeeId,
      reason: body.reason,
    });
    return { status: 200, body: success(serialiseSurcharge(decided), meta) };
  },
};

/** Withdrawn before a decision: never charged. */
export const cancelSurchargeRoute: RouteDefinition<never, never> = {
  method: 'POST',
  pattern: '/surcharge-applications/:id/cancel',
  idempotent: true,
  handle: async ({ context, database, params, meta }) => {
    const row = await loadSurcharge(database, params['id']!);
    const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'time_overages',
      action: 'create',
      siteId: asBranded<SiteId>(row.site_id),
      ownership: { isOwnRecord: row.requested_by_employee_id === employeeId },
    });
    const cancelled = await database.transaction(async (tx) => {
      const updated = await tx.query<{ id: string }>(
        `update public.surcharge_applications set status = 'cancelled'
          where id = $1 and status = 'pending_approval' returning id`,
        [row.id],
      );
      if (updated[0] === undefined) {
        throw new ApiError(
          API_ERROR_CODES.INVALID_STATUS_TRANSITION,
          'אפשר לבטל רק תוספת שממתינה להחלטה.',
        );
      }
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SURCHARGE_DECIDED,
        entityType: 'surcharge_applications',
        entityId: row.id,
        siteId: asBranded<SiteId>(row.site_id),
        previousValue: { status: row.status },
        newValue: { status: 'cancelled' },
      });
      return loadSurcharge(tx, row.id);
    });
    return { status: 200, body: success(serialiseSurcharge(cancelled), meta) };
  },
};

export const catalogWorkRoutes = [
  siteQuotaRoute,
  listSurchargesRoute,
  requestSurchargeRoute,
  customerSurchargeDecisionRoute,
  recordSurchargeDecisionRoute,
  cancelSurchargeRoute,
];
