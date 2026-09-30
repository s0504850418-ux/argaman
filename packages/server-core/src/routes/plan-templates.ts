import { businessDate } from '@argaman/business-rules';
import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';
import { createPlanTemplateSchema, updatePlanTemplateSchema } from '@argaman/shared-validation';
import type { CreatePlanTemplateInput, UpdatePlanTemplateInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';
import { inEffectOnSql } from '../versions-sql.ts';

/**
 * The plan catalog: the packages the business sells (DECISIONS.md §29).
 *
 * `plan_templates` was built "editable through the admin UI" and shipped with
 * no endpoint, so the owner typed visits, hours and price by hand on every
 * site. This is that endpoint.
 *
 * **No permission is added.** The matrix has no row of its own for templates,
 * and these routes ride on the two it already has for the plans they fill in:
 *
 *   * reading is `site_plans` (R) — management and the office, exactly the
 *     audience the RLS policy `plan_templates_select_staff` already grants;
 *   * writing is `site_plans` (C), **narrowed to `owner_admin`**. The table
 *     comment says "editable by management", and a price list is the owner's
 *     to set; the office still picks from it when it changes a site's plan.
 *     Narrowing a row is not widening one.
 *
 * A template is edited in place, unlike a site plan, because nothing points at
 * its terms: a site plan snapshots them. Every edit is audited with the terms
 * before and after, because a price change is one of the things Doc 2 §9 says
 * is always audited. A template is retired, never deleted: a site plan names
 * the template it came from.
 */

interface TemplateRow {
  id: string;
  name: string;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  sos_hourly_rate: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

const TEMPLATE_COLUMNS = `id, name, visits_per_month, hours_per_visit::text as hours_per_visit,
        monthly_price::text as monthly_price, sos_hourly_rate::text as sos_hourly_rate,
        is_active, created_at, updated_at`;

function serialiseTemplate(row: TemplateRow) {
  return {
    id: row.id,
    name: row.name,
    visits_per_month: row.visits_per_month,
    hours_per_visit: row.hours_per_visit,
    monthly_price: row.monthly_price,
    sos_hourly_rate: row.sos_hourly_rate,
    is_active: row.is_active,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  };
}

/** `site_plans` (C) from the matrix, then management only. */
function assertMayEditCatalog(context: RequestContext): void {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'site_plans',
    action: 'create',
  });
  if (context.actor.kind !== 'employee' || context.actor.role !== 'owner_admin') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'עריכת מחירון המסלולים שמורה להנהלה.');
  }
}

async function assertNameFree(sql: SqlExecutor, name: string, exceptId: string | null) {
  const clash = await sql.query<{ id: string }>(
    `select id from public.plan_templates
      where lower(btrim(name)) = lower(btrim($1)) and deleted_at is null
        and ($2::uuid is null or id <> $2::uuid)`,
    [name, exceptId],
  );
  if (clash[0] !== undefined) {
    throw new ApiError(API_ERROR_CODES.CONFLICT, 'מסלול בשם זה כבר קיים.', { field: 'name' });
  }
}

export const listPlanTemplatesRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/plan-templates',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_plans',
      action: 'read',
    });
    if (context.actor.kind !== 'employee') {
      // Unreachable through the matrix (a customer's site_plans read is own
      // scope, and a catalog has no owner); stated so it stays that way.
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }

    /*
     * `linked_site_count` (round 2c, for the routes screen): the sites whose
     * plan **in force today** — the one rule, `versionInEffectOn` as SQL
     * (`inEffectOnSql`) — was made from this template. Not every version that
     * ever named it: a site that moved on is not "on" the package any more,
     * and an upcoming version is not in force yet.
     */
    const rows = await database.query<TemplateRow & { linked_site_count: string }>(
      `select ${TEMPLATE_COLUMNS},
              (select count(distinct p.site_id)::text
                 from public.site_plans p
                 join public.sites s on s.id = p.site_id and s.deleted_at is null
                where p.based_on_template_id = plan_templates.id
                  and ${inEffectOnSql('p', '$1::date')}) as linked_site_count
         from public.plan_templates
        where deleted_at is null
        order by is_active desc, monthly_price, name`,
      [businessDate(context.now)],
    );

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) => ({
            ...serialiseTemplate(row),
            linked_site_count: Number(row.linked_site_count),
          })),
        },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const createPlanTemplateRoute: RouteDefinition<CreatePlanTemplateInput, never> = {
  method: 'POST',
  pattern: '/plan-templates',
  bodySchema: createPlanTemplateSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertMayEditCatalog(context);
    await assertNameFree(database, body.name, null);

    const template = await database.transaction(async (tx) => {
      const rows = await tx.query<TemplateRow>(
        `insert into public.plan_templates
           (name, visits_per_month, hours_per_visit, monthly_price, sos_hourly_rate)
         values (btrim($1), $2, $3::numeric, $4::numeric, $5::numeric)
         returning ${TEMPLATE_COLUMNS}`,
        [
          body.name,
          body.visits_per_month,
          body.hours_per_visit,
          body.monthly_price,
          body.sos_hourly_rate ?? null,
        ],
      );
      const created = rows[0]!;
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.PLAN_TEMPLATE_CREATED,
        entityType: 'plan_templates',
        entityId: created.id,
        previousValue: null,
        newValue: serialiseTemplate(created),
      });
      return created;
    });

    return { status: 201, body: success(serialiseTemplate(template), meta) };
  },
};

export const updatePlanTemplateRoute: RouteDefinition<UpdatePlanTemplateInput, never> = {
  method: 'PATCH',
  pattern: '/plan-templates/:id',
  bodySchema: updatePlanTemplateSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertMayEditCatalog(context);
    const id = params['id']!;

    if (body.name != null) await assertNameFree(database, body.name, id);

    const template = await database.transaction(async (tx) => {
      const before = await tx.query<TemplateRow>(
        `select ${TEMPLATE_COLUMNS} from public.plan_templates
          where id = $1 and deleted_at is null for update`,
        [id],
      );
      const previous = before[0];
      if (previous === undefined) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'המסלול לא נמצא.');
      }

      const rows = await tx.query<TemplateRow>(
        `update public.plan_templates
            set name = coalesce(btrim($2), name),
                visits_per_month = coalesce($3, visits_per_month),
                hours_per_visit = coalesce($4::numeric, hours_per_visit),
                monthly_price = coalesce($5::numeric, monthly_price),
                sos_hourly_rate = case when $6 then $7::numeric else sos_hourly_rate end,
                is_active = coalesce($8, is_active)
          where id = $1
          returning ${TEMPLATE_COLUMNS}`,
        [
          id,
          body.name ?? null,
          body.visits_per_month ?? null,
          body.hours_per_visit ?? null,
          body.monthly_price ?? null,
          body.sos_hourly_rate !== undefined,
          body.sos_hourly_rate ?? null,
          body.is_active ?? null,
        ],
      );
      const updated = rows[0]!;
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.PLAN_TEMPLATE_UPDATED,
        entityType: 'plan_templates',
        entityId: updated.id,
        previousValue: serialiseTemplate(previous),
        newValue: serialiseTemplate(updated),
      });
      return updated;
    });

    return { status: 200, body: success(serialiseTemplate(template), meta) };
  },
};

export const planTemplateRoutes = [
  listPlanTemplatesRoute,
  createPlanTemplateRoute,
  updatePlanTemplateRoute,
];
