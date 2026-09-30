import {
  API_ERROR_CODES,
  AUDIT_ACTION_LABELS,
  AUDIT_ENTITY_LABELS,
  BUSINESS_TIMEZONE,
  asBranded,
  auditCodesMatching,
} from '@argaman/shared-types';
import type { ActorType, SiteId } from '@argaman/shared-types';
import { createInternalNoteSchema, listAuditLogQuerySchema } from '@argaman/shared-validation';
import type { CreateInternalNoteInput, ListAuditLogQuery } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Internal notes, and the audit trail.
 *
 * Both are rows in `PERMISSION_MATRIX.md` that nothing served until now, and
 * both are staff-only in a way worth stating twice.
 *
 * A note is "never exposed to customer portal, enforced via RLS" in `ERD.md`
 * section 12. The API layer says the same thing independently: no customer
 * role appears in the matrix row, so default-deny refuses one before the
 * policy is ever consulted. That is the two-layer arrangement the checklist
 * asks for, and here the stakes are plain — a remark about a customer written
 * for colleagues must not reach the customer.
 *
 * The audit log is `owner_admin` and nobody else, and is read-only in the
 * strongest sense available: the table refuses UPDATE and DELETE at the grant
 * level, so there is no write endpoint here to omit. Every entry was written
 * by the operation it describes, inside that operation's transaction.
 */

interface InternalNoteRow {
  id: string;
  site_id: string;
  body: string;
  created_by_employee_id: string;
  created_by_name: string;
  created_at: Date;
}

function serialiseNote(row: InternalNoteRow) {
  return {
    id: row.id,
    site_id: row.site_id,
    body: row.body,
    created_by_employee_id: row.created_by_employee_id,
    created_by_name: row.created_by_name,
    created_at: toIsoString(row.created_at),
  };
}

export const listInternalNotesRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/sites/:id/internal-notes',
  handle: async ({ context, database, params, meta }) => {
    const siteId = asBranded<SiteId>(params['id']!);
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'internal_notes',
      action: 'read',
      siteId,
    });

    const rows = await database.query<InternalNoteRow>(
      `select n.id, n.site_id, n.body, n.created_by_employee_id,
              e.full_name as created_by_name, n.created_at
         from public.internal_notes n
         join public.employees e on e.id = n.created_by_employee_id
        where n.site_id = $1 and n.deleted_at is null
        order by n.created_at desc, n.id desc`,
      [siteId],
    );

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseNote) },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const createInternalNoteRoute: RouteDefinition<CreateInternalNoteInput, never> = {
  method: 'POST',
  pattern: '/sites/:id/internal-notes',
  bodySchema: createInternalNoteSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const siteId = asBranded<SiteId>(params['id']!);
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'internal_notes',
      action: 'create',
      siteId,
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const employeeId = context.actor.employeeId;

    const rows = await database.query<InternalNoteRow>(
      `insert into public.internal_notes (site_id, body, created_by_employee_id)
       values ($1, $2, $3)
       returning id, site_id, body, created_by_employee_id, created_at,
                 (select full_name from public.employees where id = $3) as created_by_name`,
      [siteId, body.body, employeeId],
    );

    /*
     * No audit entry.
     *
     * Doc 2 section 9 lists what the audit log covers — plans, prices,
     * overages, approvals, permission changes, assignments, charges,
     * cancellations, freezes — and a remark about a site is none of them. The
     * note carries its own author and time, which is the record it needs.
     */

    return { status: 201, body: success(serialiseNote(rows[0]!), meta) };
  },
};

interface AuditRow {
  id: string;
  actor_type: ActorType | null;
  actor_employee_id: string | null;
  actor_customer_user_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  site_id: string | null;
  previous_value: unknown;
  new_value: unknown;
  request_id: string | null;
  tenant_boundary_override_used: boolean;
  occurred_at: Date;
}

export const listAuditLogRoute: RouteDefinition<never, ListAuditLogQuery> = {
  method: 'GET',
  pattern: '/audit-log',
  querySchema: listAuditLogQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'audit_log',
      action: 'read',
      ...(query.site_id ? { siteId: asBranded<SiteId>(query.site_id) } : {}),
    });

    const cursor = decodeInstantCursor(query.cursor);

    /*
     * The free-text search (round 2d item 1.3). A person types Hebrew —
     * "מסלול", a colleague's name — but the rows hold codes, so the shared
     * label table answers which codes those words name and the query matches
     * codes by list. The actor's name is the one searchable text the rows
     * join, searched with the same `position()` idiom every other list uses.
     * Ids match by substring so a pasted uuid (or its prefix) finds its rows.
     */
    const q = query.q ?? null;
    const actionCodes = q === null ? [] : auditCodesMatching(AUDIT_ACTION_LABELS, q);
    const entityCodes = q === null ? [] : auditCodesMatching(AUDIT_ENTITY_LABELS, q);

    const rows = await database.query<AuditRow>(
      `select a.id, a.actor_type::text as actor_type, a.actor_employee_id,
              a.actor_customer_user_id,
              coalesce(e.full_name, cu.full_name) as actor_name,
              a.action, a.entity_type, a.entity_id, a.site_id,
              a.previous_value, a.new_value, a.request_id,
              a.tenant_boundary_override_used, a.occurred_at
         from public.audit_log a
         left join public.employees e on e.id = a.actor_employee_id
         left join public.customer_users cu on cu.id = a.actor_customer_user_id
        where ($1::text is null or a.entity_type = $1::text)
          and ($2::uuid is null or a.entity_id = $2::uuid)
          and ($3::uuid is null or a.site_id = $3::uuid)
          and ($4::text is null or a.action = $4::text)
          and ($5::uuid is null or a.actor_employee_id = $5::uuid)
          -- A day means a day in Jerusalem, stated rather than inherited from
          -- whatever timezone the connection happens to have: an entry at ten
          -- at night on the fifth is on the fifth for the person reading it,
          -- and would fall on the sixth under a UTC session.
          and ($6::date is null
               or (a.occurred_at at time zone $11::text)::date >= $6::date)
          and ($7::date is null
               or (a.occurred_at at time zone $11::text)::date <= $7::date)
          and ($8::boolean is not true or a.tenant_boundary_override_used)
          and ($13::text is null
               or position(lower($13) in lower(coalesce(e.full_name, cu.full_name, ''))) > 0
               or a.action = any($14::text[])
               or a.entity_type = any($15::text[])
               or position(lower($13) in coalesce(a.entity_id::text, '')) > 0
               or position(lower($13) in coalesce(a.request_id::text, '')) > 0)
          and ($9::timestamptz is null or (a.occurred_at, a.id) < ($9::timestamptz, $12::uuid))
        order by a.occurred_at desc, a.id desc
        limit $10`,
      [
        query.entity_type ?? null,
        query.entity_id ?? null,
        query.site_id ?? null,
        query.action ?? null,
        query.actor_employee_id ?? null,
        query.from ?? null,
        query.to ?? null,
        query.override_used ?? null,
        cursor?.instant ?? null,
        query.limit,
        BUSINESS_TIMEZONE,
        cursor?.id ?? null,
        q,
        actionCodes,
        entityCodes,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.audit_log', column: 'occurred_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) => ({
            id: row.id,
            actor_type: row.actor_type,
            actor_employee_id: row.actor_employee_id,
            actor_customer_user_id: row.actor_customer_user_id,
            actor_name: row.actor_name,
            action: row.action,
            entity_type: row.entity_type,
            entity_id: row.entity_id,
            site_id: row.site_id,
            previous_value: row.previous_value,
            new_value: row.new_value,
            request_id: row.request_id,
            tenant_boundary_override_used: row.tenant_boundary_override_used,
            occurred_at: toIsoString(row.occurred_at),
          })),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const staffRecordRoutes = [
  listInternalNotesRoute,
  createInternalNoteRoute,
  listAuditLogRoute,
];
