import { API_ERROR_CODES } from '@argaman/shared-types';
import type { OfflineReconciliationStatus } from '@argaman/shared-types';
import {
  listOfflineReconciliationQuerySchema,
  resolveOfflineReconciliationSchema,
  submitOfflineReconciliationSchema,
} from '@argaman/shared-validation';
import type {
  ListOfflineReconciliationQuery,
  ResolveOfflineReconciliationInput,
  SubmitOfflineReconciliationInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { decodeSingleCursor, encodeCursor, toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The office queue for offline work nobody could send (OFFLINE_SYNC_SPEC.md §7).
 *
 * A technician's phone keeps their unsent changes sealed when their session
 * ends. If they sign in again, the queue simply resumes. If somebody else signs
 * in on that phone instead — the device was handed back, or the account was
 * disabled — the app hands the sealed items here and removes them from the
 * device, so a technician's afternoon is neither lost nor shown to a colleague.
 *
 * Three rules shape the file:
 *
 *   * **Submitting shows nothing.** The response is a count. The person signed
 *     in never reads another person's work back through this door.
 *   * **Nothing is applied.** The office decides what still applies and does it
 *     through the normal screens, then records here what it did, with a note.
 *   * **A hand-over retried is not a second hand-over.** Items are unique per
 *     original owner and device change id.
 */

interface ItemRow {
  id: string;
  original_auth_user_id: string;
  original_employee_id: string | null;
  original_employee_name: string | null;
  submitted_by_employee_id: string;
  submitted_by_name: string;
  client_change_id: string;
  item_kind: string;
  entity: string;
  entity_id: string;
  payload: Record<string, unknown>;
  client_timestamp: Date | null;
  last_error: string | null;
  status: OfflineReconciliationStatus;
  resolution_note: string | null;
  resolved_by_employee_id: string | null;
  resolved_at: Date | null;
  created_at: Date;
}

const ITEM_COLUMNS = `r.id, r.original_auth_user_id, r.original_employee_id,
       original.full_name as original_employee_name,
       r.submitted_by_employee_id, submitter.full_name as submitted_by_name,
       r.client_change_id, r.item_kind, r.entity, r.entity_id, r.payload, r.client_timestamp,
       r.last_error, r.status::text as status, r.resolution_note, r.resolved_by_employee_id,
       r.resolved_at, r.created_at`;

const ITEM_FROM = `public.offline_reconciliation_items r
  left join public.employees original on original.id = r.original_employee_id
  join public.employees submitter on submitter.id = r.submitted_by_employee_id`;

function serialise(row: ItemRow) {
  return {
    id: row.id,
    original_auth_user_id: row.original_auth_user_id,
    original_employee_id: row.original_employee_id,
    original_employee_name: row.original_employee_name,
    submitted_by_employee_id: row.submitted_by_employee_id,
    submitted_by_name: row.submitted_by_name,
    client_change_id: row.client_change_id,
    item_kind: row.item_kind,
    entity: row.entity,
    entity_id: row.entity_id,
    payload: row.payload,
    client_timestamp: row.client_timestamp === null ? null : toIsoString(row.client_timestamp),
    last_error: row.last_error,
    status: row.status,
    resolution_note: row.resolution_note,
    resolved_by_employee_id: row.resolved_by_employee_id,
    resolved_at: row.resolved_at === null ? null : toIsoString(row.resolved_at),
    created_at: toIsoString(row.created_at),
  };
}

export const submitOfflineReconciliationRoute: RouteDefinition<
  SubmitOfflineReconciliationInput,
  never
> = {
  method: 'POST',
  pattern: '/offline-reconciliation',
  bodySchema: submitOfflineReconciliationSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'offline_reconciliation',
      action: 'create',
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const submitter = context.actor.employeeId;

    const outcome = await database.transaction(async (tx) => {
      // The employee the work belonged to, when the identity still has one.
      // A disabled account still resolves; a deleted one does not, and the
      // auth user id alone is kept.
      const owners = await tx.query<{ id: string }>(
        `select id from public.employees where auth_user_id = $1`,
        [body.original_auth_user_id],
      );
      const originalEmployeeId = owners[0]?.id ?? null;

      let received = 0;
      for (const item of body.items) {
        const inserted = await tx.query<{ id: string }>(
          `insert into public.offline_reconciliation_items
             (original_auth_user_id, original_employee_id, submitted_by_employee_id,
              client_change_id, item_kind, entity, entity_id, payload, client_timestamp,
              last_error)
           values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz, $10)
           on conflict (original_auth_user_id, client_change_id) do nothing
           returning id`,
          [
            body.original_auth_user_id,
            originalEmployeeId,
            submitter,
            item.client_change_id,
            item.kind,
            item.entity,
            item.entity_id,
            JSON.stringify(item.payload),
            item.client_timestamp ?? null,
            item.last_error ?? null,
          ],
        );
        if (inserted.length > 0) received += 1;
      }

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.OFFLINE_WORK_SUBMITTED,
        entityType: 'offline_reconciliation_items',
        entityId: null,
        newValue: {
          original_auth_user_id: body.original_auth_user_id,
          original_employee_id: originalEmployeeId,
          items: body.items.length,
          received,
        },
      });

      return { received, alreadyReceived: body.items.length - received };
    });

    return {
      status: 201,
      body: success(
        { received: outcome.received, already_received: outcome.alreadyReceived },
        meta,
      ),
    };
  },
};

export const listOfflineReconciliationRoute: RouteDefinition<
  never,
  ListOfflineReconciliationQuery
> = {
  method: 'GET',
  pattern: '/offline-reconciliation',
  querySchema: listOfflineReconciliationQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'offline_reconciliation',
      action: 'read',
    });

    const rows = await database.query<ItemRow>(
      `select ${ITEM_COLUMNS}
         from ${ITEM_FROM}
        where ($1::text is null or r.status::text = $1::text)
          and ($2::timestamptz is null or r.created_at < $2::timestamptz)
        order by r.created_at desc, r.id desc
        limit $3`,
      [query.status ?? null, decodeSingleCursor(query.cursor), query.limit],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? encodeCursor(toIsoString(last.created_at))
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialise) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const resolveOfflineReconciliationRoute: RouteDefinition<
  ResolveOfflineReconciliationInput,
  never
> = {
  method: 'POST',
  pattern: '/offline-reconciliation/:id/resolve',
  bodySchema: resolveOfflineReconciliationSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'offline_reconciliation',
      action: 'update',
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const resolver = context.actor.employeeId;
    const id = params['id']!;

    const resolved = await database.transaction(async (tx) => {
      const updated = await tx.query<{ id: string }>(
        `update public.offline_reconciliation_items
            set status = $2::public.offline_reconciliation_status,
                resolution_note = $3,
                resolved_by_employee_id = $4,
                resolved_at = now()
          where id = $1 and status = 'pending'
          returning id`,
        [id, body.outcome, body.note, resolver],
      );

      if (updated.length === 0) {
        const exists = await tx.query<{ status: string }>(
          `select status::text as status from public.offline_reconciliation_items where id = $1`,
          [id],
        );
        if (exists.length === 0) {
          throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הפריט לא נמצא.');
        }
        throw new ApiError(
          API_ERROR_CODES.INVALID_STATUS_TRANSITION,
          'הפריט כבר טופל. הטיפול שנרשם אינו משתנה.',
        );
      }

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.OFFLINE_WORK_RESOLVED,
        entityType: 'offline_reconciliation_items',
        entityId: id,
        previousValue: { status: 'pending' },
        newValue: { status: body.outcome, note: body.note },
      });

      const rows = await tx.query<ItemRow>(
        `select ${ITEM_COLUMNS} from ${ITEM_FROM} where r.id = $1`,
        [id],
      );
      return rows[0]!;
    });

    return { status: 200, body: success(serialise(resolved), meta) };
  },
};

export const offlineReconciliationRoutes = [
  submitOfflineReconciliationRoute,
  listOfflineReconciliationRoute,
  resolveOfflineReconciliationRoute,
];
