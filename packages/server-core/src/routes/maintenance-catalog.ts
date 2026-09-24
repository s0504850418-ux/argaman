import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';
import {
  createMaintenanceItemSchema,
  createMaintenanceSurchargeSchema,
  createSosTriggerReasonSchema,
  updateMaintenanceItemSchema,
  updateMaintenanceSurchargeSchema,
  updateMaintenanceTierSchema,
  updateSosTriggerReasonSchema,
} from '@argaman/shared-validation';
import type {
  CreateMaintenanceItemInput,
  CreateMaintenanceSurchargeInput,
  CreateSosTriggerReasonInput,
  UpdateMaintenanceItemInput,
  UpdateMaintenanceSurchargeInput,
  UpdateMaintenanceTierInput,
  UpdateSosTriggerReasonInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The maintenance catalog (DECISIONS.md §36): tiers A/B/C, the work each one
 * includes, the fixed-price surcharges and the reasons an emergency call is
 * opened.
 *
 * `maintenance_catalog` in the matrix, the one row the owner approved on
 * 2026-09-24: every member of staff reads it — a technician has to see what a
 * tier includes — and management alone edits it. No customer role reads it.
 *
 * Stage 1 only. Nothing here charges anything or touches the hour quota;
 * linking work to a tier is a money rule still waiting on the owner.
 *
 * Every edit is audited with the row before and after. Rows are retired, never
 * deleted, so an item that was offered stays findable.
 */

type Table =
  | 'maintenance_rate_tiers'
  | 'maintenance_catalog_items'
  | 'maintenance_surcharges'
  | 'sos_trigger_reasons';

interface TierRow {
  id: string;
  code: string;
  name: string;
  max_items: number | null;
  max_repairs_per_item: number | null;
  quota_hours: string;
  sort_order: number;
  is_active: boolean;
}

interface ItemRow {
  id: string;
  tier_id: string;
  name: string;
  limit_note: string | null;
  sort_order: number;
  is_active: boolean;
}

interface SurchargeRow {
  id: string;
  name: string;
  amount: string;
  sort_order: number;
  is_active: boolean;
}

interface ReasonRow {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
}

const TIER_COLUMNS = `id, code, name, max_items, max_repairs_per_item,
        quota_hours::text as quota_hours, sort_order, is_active`;
const ITEM_COLUMNS = `id, tier_id, name, limit_note, sort_order, is_active`;
const SURCHARGE_COLUMNS = `id, name, amount::text as amount, sort_order, is_active`;
const REASON_COLUMNS = `id, name, sort_order, is_active`;

function assertMayRead(context: RequestContext): void {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'maintenance_catalog',
    action: 'read',
  });
}

function assertMayEdit(context: RequestContext, action: 'create' | 'update'): void {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'maintenance_catalog',
    action,
  });
}

const NAME_TAKEN: Record<Table, string> = {
  maintenance_rate_tiers: 'תעריף בשם זה כבר קיים.',
  maintenance_catalog_items: 'פריט בשם זה כבר קיים במחירון.',
  maintenance_surcharges: 'תוספת בשם זה כבר קיימת.',
  sos_trigger_reasons: 'עילה בשם זה כבר קיימת.',
};

const NOT_FOUND: Record<Table, string> = {
  maintenance_rate_tiers: 'התעריף לא נמצא.',
  maintenance_catalog_items: 'הפריט לא נמצא.',
  maintenance_surcharges: 'התוספת לא נמצאה.',
  sos_trigger_reasons: 'העילה לא נמצאה.',
};

/** The names are unique across the whole list, retired rows included. */
async function assertNameFree(
  sql: SqlExecutor,
  table: Table,
  name: string,
  exceptId: string | null,
): Promise<void> {
  const clash = await sql.query<{ id: string }>(
    `select id from public.${table}
      where lower(btrim(name)) = lower(btrim($1))
        and ($2::uuid is null or id <> $2::uuid)`,
    [name, exceptId],
  );
  if (clash[0] !== undefined) {
    throw new ApiError(API_ERROR_CODES.CONFLICT, NAME_TAKEN[table], { field: 'name' });
  }
}

async function lockRow<Row>(
  sql: SqlExecutor,
  table: Table,
  columns: string,
  id: string,
): Promise<Row> {
  const rows = await sql.query<Row>(
    `select ${columns} from public.${table} where id = $1 for update`,
    [id],
  );
  const row = rows[0];
  if (row === undefined) throw new ApiError(API_ERROR_CODES.NOT_FOUND, NOT_FOUND[table]);
  return row;
}

async function audit(
  sql: SqlExecutor,
  context: RequestContext,
  table: Table,
  id: string,
  previous: unknown,
  next: unknown,
): Promise<void> {
  await writeAuditEntry(sql, context, {
    action:
      previous === null
        ? AUDIT_ACTIONS.MAINTENANCE_CATALOG_CREATED
        : AUDIT_ACTIONS.MAINTENANCE_CATALOG_UPDATED,
    entityType: table,
    entityId: id,
    previousValue: previous,
    newValue: next,
  });
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export const getMaintenanceCatalogRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/maintenance-catalog',
  handle: async ({ context, database, meta }) => {
    assertMayRead(context);

    // Management sees retired rows too, to restore them; everybody else reads
    // only what is offered.
    const withRetired = context.actor.kind === 'employee' && context.actor.role === 'owner_admin';
    const active = withRetired ? 'true' : 'is_active';

    const tiers = await database.query<TierRow>(
      `select ${TIER_COLUMNS} from public.maintenance_rate_tiers
        where ${active} order by sort_order, code`,
    );
    const items = await database.query<ItemRow>(
      `select ${ITEM_COLUMNS} from public.maintenance_catalog_items
        where ${active} order by sort_order, name`,
    );
    const surcharges = await database.query<SurchargeRow>(
      `select ${SURCHARGE_COLUMNS} from public.maintenance_surcharges
        where ${active} order by sort_order, name`,
    );
    const reasons = await database.query<ReasonRow>(
      `select ${REASON_COLUMNS} from public.sos_trigger_reasons
        where ${active} order by sort_order, name`,
    );

    return {
      status: 200,
      body: success(
        {
          tiers: tiers.map((tier) => ({
            ...tier,
            items: items.filter((item) => item.tier_id === tier.id),
          })),
          surcharges,
          sos_reasons: reasons,
        },
        meta,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// Tiers: edited, never added — A, B and C are the catalog's shape
// ---------------------------------------------------------------------------

export const updateMaintenanceTierRoute: RouteDefinition<UpdateMaintenanceTierInput, never> = {
  method: 'PATCH',
  pattern: '/maintenance-catalog/tiers/:id',
  bodySchema: updateMaintenanceTierSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertMayEdit(context, 'update');
    const id = params['id']!;
    if (body.name != null) await assertNameFree(database, 'maintenance_rate_tiers', body.name, id);

    const tier = await database.transaction(async (tx) => {
      const previous = await lockRow<TierRow>(tx, 'maintenance_rate_tiers', TIER_COLUMNS, id);
      const rows = await tx.query<TierRow>(
        `update public.maintenance_rate_tiers
            set name = coalesce(btrim($2), name),
                max_items = case when $3::boolean then $4::integer else max_items end,
                max_repairs_per_item = case when $5::boolean then $6::integer else max_repairs_per_item end,
                quota_hours = coalesce($7::numeric, quota_hours),
                is_active = coalesce($8, is_active)
          where id = $1
          returning ${TIER_COLUMNS}`,
        [
          id,
          body.name ?? null,
          body.max_items !== undefined,
          body.max_items ?? null,
          body.max_repairs_per_item !== undefined,
          body.max_repairs_per_item ?? null,
          body.quota_hours ?? null,
          body.is_active ?? null,
        ],
      );
      const updated = rows[0]!;
      await audit(tx, context, 'maintenance_rate_tiers', id, previous, updated);
      return updated;
    });

    return { status: 200, body: success(tier, meta) };
  },
};

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

async function assertTierExists(sql: SqlExecutor, tierId: string): Promise<void> {
  const rows = await sql.query<{ id: string }>(
    `select id from public.maintenance_rate_tiers where id = $1`,
    [tierId],
  );
  if (rows[0] === undefined) {
    throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'התעריף לא נמצא.', { field: 'tier_id' });
  }
}

export const createMaintenanceItemRoute: RouteDefinition<CreateMaintenanceItemInput, never> = {
  method: 'POST',
  pattern: '/maintenance-catalog/items',
  bodySchema: createMaintenanceItemSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertMayEdit(context, 'create');
    await assertTierExists(database, body.tier_id);
    await assertNameFree(database, 'maintenance_catalog_items', body.name, null);

    const item = await database.transaction(async (tx) => {
      const rows = await tx.query<ItemRow>(
        `insert into public.maintenance_catalog_items (tier_id, name, limit_note, sort_order)
         values ($1, btrim($2), $3,
                 coalesce($4, (select coalesce(max(sort_order), 0) + 1
                                 from public.maintenance_catalog_items where tier_id = $1)))
         returning ${ITEM_COLUMNS}`,
        [body.tier_id, body.name, body.limit_note, body.sort_order ?? null],
      );
      const created = rows[0]!;
      await audit(tx, context, 'maintenance_catalog_items', created.id, null, created);
      return created;
    });

    return { status: 201, body: success(item, meta) };
  },
};

export const updateMaintenanceItemRoute: RouteDefinition<UpdateMaintenanceItemInput, never> = {
  method: 'PATCH',
  pattern: '/maintenance-catalog/items/:id',
  bodySchema: updateMaintenanceItemSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertMayEdit(context, 'update');
    const id = params['id']!;
    if (body.tier_id != null) await assertTierExists(database, body.tier_id);
    if (body.name != null) {
      await assertNameFree(database, 'maintenance_catalog_items', body.name, id);
    }

    const item = await database.transaction(async (tx) => {
      const previous = await lockRow<ItemRow>(tx, 'maintenance_catalog_items', ITEM_COLUMNS, id);
      const rows = await tx.query<ItemRow>(
        `update public.maintenance_catalog_items
            set tier_id = coalesce($2::uuid, tier_id),
                name = coalesce(btrim($3), name),
                limit_note = case when $4::boolean then $5::text else limit_note end,
                sort_order = coalesce($6, sort_order),
                is_active = coalesce($7, is_active)
          where id = $1
          returning ${ITEM_COLUMNS}`,
        [
          id,
          body.tier_id ?? null,
          body.name ?? null,
          body.limit_note !== undefined,
          body.limit_note ?? null,
          body.sort_order ?? null,
          body.is_active ?? null,
        ],
      );
      const updated = rows[0]!;
      await audit(tx, context, 'maintenance_catalog_items', id, previous, updated);
      return updated;
    });

    return { status: 200, body: success(item, meta) };
  },
};

// ---------------------------------------------------------------------------
// Surcharges
// ---------------------------------------------------------------------------

export const createMaintenanceSurchargeRoute: RouteDefinition<
  CreateMaintenanceSurchargeInput,
  never
> = {
  method: 'POST',
  pattern: '/maintenance-catalog/surcharges',
  bodySchema: createMaintenanceSurchargeSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertMayEdit(context, 'create');
    await assertNameFree(database, 'maintenance_surcharges', body.name, null);

    const surcharge = await database.transaction(async (tx) => {
      const rows = await tx.query<SurchargeRow>(
        `insert into public.maintenance_surcharges (name, amount, sort_order)
         values (btrim($1), $2::numeric,
                 coalesce($3, (select coalesce(max(sort_order), 0) + 1
                                 from public.maintenance_surcharges)))
         returning ${SURCHARGE_COLUMNS}`,
        [body.name, body.amount, body.sort_order ?? null],
      );
      const created = rows[0]!;
      await audit(tx, context, 'maintenance_surcharges', created.id, null, created);
      return created;
    });

    return { status: 201, body: success(surcharge, meta) };
  },
};

export const updateMaintenanceSurchargeRoute: RouteDefinition<
  UpdateMaintenanceSurchargeInput,
  never
> = {
  method: 'PATCH',
  pattern: '/maintenance-catalog/surcharges/:id',
  bodySchema: updateMaintenanceSurchargeSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertMayEdit(context, 'update');
    const id = params['id']!;
    if (body.name != null) await assertNameFree(database, 'maintenance_surcharges', body.name, id);

    const surcharge = await database.transaction(async (tx) => {
      const previous = await lockRow<SurchargeRow>(
        tx,
        'maintenance_surcharges',
        SURCHARGE_COLUMNS,
        id,
      );
      const rows = await tx.query<SurchargeRow>(
        `update public.maintenance_surcharges
            set name = coalesce(btrim($2), name),
                amount = coalesce($3::numeric, amount),
                sort_order = coalesce($4, sort_order),
                is_active = coalesce($5, is_active)
          where id = $1
          returning ${SURCHARGE_COLUMNS}`,
        [
          id,
          body.name ?? null,
          body.amount ?? null,
          body.sort_order ?? null,
          body.is_active ?? null,
        ],
      );
      const updated = rows[0]!;
      await audit(tx, context, 'maintenance_surcharges', id, previous, updated);
      return updated;
    });

    return { status: 200, body: success(surcharge, meta) };
  },
};

// ---------------------------------------------------------------------------
// SOS reasons
// ---------------------------------------------------------------------------

export const createSosTriggerReasonRoute: RouteDefinition<CreateSosTriggerReasonInput, never> = {
  method: 'POST',
  pattern: '/maintenance-catalog/sos-reasons',
  bodySchema: createSosTriggerReasonSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertMayEdit(context, 'create');
    await assertNameFree(database, 'sos_trigger_reasons', body.name, null);

    const reason = await database.transaction(async (tx) => {
      const rows = await tx.query<ReasonRow>(
        `insert into public.sos_trigger_reasons (name, sort_order)
         values (btrim($1),
                 coalesce($2, (select coalesce(max(sort_order), 0) + 1
                                 from public.sos_trigger_reasons)))
         returning ${REASON_COLUMNS}`,
        [body.name, body.sort_order ?? null],
      );
      const created = rows[0]!;
      await audit(tx, context, 'sos_trigger_reasons', created.id, null, created);
      return created;
    });

    return { status: 201, body: success(reason, meta) };
  },
};

export const updateSosTriggerReasonRoute: RouteDefinition<UpdateSosTriggerReasonInput, never> = {
  method: 'PATCH',
  pattern: '/maintenance-catalog/sos-reasons/:id',
  bodySchema: updateSosTriggerReasonSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertMayEdit(context, 'update');
    const id = params['id']!;
    if (body.name != null) await assertNameFree(database, 'sos_trigger_reasons', body.name, id);

    const reason = await database.transaction(async (tx) => {
      const previous = await lockRow<ReasonRow>(tx, 'sos_trigger_reasons', REASON_COLUMNS, id);
      const rows = await tx.query<ReasonRow>(
        `update public.sos_trigger_reasons
            set name = coalesce(btrim($2), name),
                sort_order = coalesce($3, sort_order),
                is_active = coalesce($4, is_active)
          where id = $1
          returning ${REASON_COLUMNS}`,
        [id, body.name ?? null, body.sort_order ?? null, body.is_active ?? null],
      );
      const updated = rows[0]!;
      await audit(tx, context, 'sos_trigger_reasons', id, previous, updated);
      return updated;
    });

    return { status: 200, body: success(reason, meta) };
  },
};

export const maintenanceCatalogRoutes = [
  getMaintenanceCatalogRoute,
  updateMaintenanceTierRoute,
  createMaintenanceItemRoute,
  updateMaintenanceItemRoute,
  createMaintenanceSurchargeRoute,
  updateMaintenanceSurchargeRoute,
  createSosTriggerReasonRoute,
  updateSosTriggerReasonRoute,
];
