import { businessDate, maintenanceDueOn, maintenanceNextDue } from '@argaman/business-rules';
import type { MaintenanceDue } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import {
  createMaintenancePlanRowSchema,
  updateMaintenancePlanRowSchema,
} from '@argaman/shared-validation';
import type {
  CreateMaintenancePlanRowInput,
  MaintenancePlanRowInput,
  UpdateMaintenancePlanRowInput,
} from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import type { SqlExecutor } from '../database.ts';
import { demoFilter } from '../demo.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { toIsoString } from '../pagination.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The preventive-maintenance plan of a site (round 2d part 2, owner
 * decisions 1-10, approved 2026-09-30 evening).
 *
 * A plan is per site and born empty: rows of "equipment · quantity · every N
 * months · anchored from a date". The owner and the office write it (the
 * matrix's `site_maintenance_plans` rows, mirroring `site_plans`); the
 * technician never reads this screen — what is due rides the visit payload.
 * Removal is deactivation, nothing is deleted, and every change is audited.
 *
 * What a visit asks for is computed in @argaman/business-rules
 * (maintenance-plan.ts): due dates are anchor + k * frequency months, the
 * latest elapsed cycle stands for the missed ones, and a due at or before
 * the row's last completed due counts as done (owner condition 1) — so
 * editing a live row never resurrects a marked cycle.
 */

export interface PlanRowRecord {
  id: string;
  site_id: string;
  template_id: string | null;
  equipment_label: string;
  quantity: number;
  frequency_months: number;
  anchor_date: string;
  active: boolean;
  disabled_at: Date | null;
  version: number;
  created_at: Date;
}

interface LastCompletionRow {
  plan_row_id: string;
  last_due: string;
  last_completed_at: Date;
  last_completed_by_name: string | null;
}

const ROW_COLUMNS = `r.id, r.site_id, r.template_id, r.equipment_label, r.quantity,
        r.frequency_months, r.anchor_date::text as anchor_date, r.active,
        r.disabled_at, r.version, r.created_at`;

async function loadPlanRow(sql: SqlExecutor, rowId: string): Promise<PlanRowRecord> {
  const rows = await sql.query<PlanRowRecord>(
    `select ${ROW_COLUMNS} from public.site_maintenance_plan_rows r where r.id = $1`,
    [rowId],
  );
  const row = rows[0];
  if (row === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'שורת התחזוקה המונעת לא נמצאה.');
  }
  return row;
}

async function lastCompletions(
  sql: SqlExecutor,
  planRowIds: readonly string[],
): Promise<Map<string, LastCompletionRow>> {
  if (planRowIds.length === 0) return new Map();
  const rows = await sql.query<LastCompletionRow>(
    `select c.plan_row_id, max(c.due_date)::text as last_due,
            max(c.completed_at) as last_completed_at,
            (array_agg(e.full_name order by c.due_date desc))[1] as last_completed_by_name
       from public.visit_maintenance_completions c
       left join public.employees e on e.id = c.completed_by_employee_id
      where c.plan_row_id = any($1::uuid[])
      group by c.plan_row_id`,
    [[...planRowIds]],
  );
  return new Map(rows.map((row) => [row.plan_row_id, row]));
}

function serialiseRow(row: PlanRowRecord, last: LastCompletionRow | undefined, today: string) {
  const lastDue = last?.last_due ?? null;
  return {
    id: row.id,
    site_id: row.site_id,
    template_id: row.template_id,
    equipment_label: row.equipment_label,
    quantity: row.quantity,
    frequency_months: row.frequency_months,
    anchor_date: row.anchor_date,
    active: row.active,
    disabled_at: row.disabled_at === null ? null : toIsoString(row.disabled_at),
    version: row.version,
    created_at: toIsoString(row.created_at),
    /** The next anchored target after the last completion. */
    next_due: maintenanceNextDue(row, lastDue),
    /** What the plan asks for today, if anything — with its overdue flag. */
    due_now: row.active ? maintenanceDueOn(row, lastDue, today) : null,
    last_completed:
      last === undefined
        ? null
        : {
            due_date: last.last_due,
            completed_at: toIsoString(last.last_completed_at),
            completed_by_name: last.last_completed_by_name,
          },
  };
}

/**
 * The anchor the wizard and the create endpoint default to: the start of the
 * site's plan in force today, else the newest version's start, else today —
 * a site set up without a plan still gets a workable anchor.
 */
async function defaultAnchor(
  sql: SqlExecutor,
  context: RequestContext,
  siteId: string,
): Promise<string> {
  const today = businessDate(context.now);
  const rows = await sql.query<{ valid_from: string }>(
    `select valid_from::text as valid_from
       from public.site_plans
      where site_id = $1
      order by (valid_from <= $2::date and (valid_to is null or valid_to >= $2::date)) desc,
               valid_from desc
      limit 1`,
    [siteId, today],
  );
  return rows[0]?.valid_from ?? today;
}

/**
 * Inserts plan rows — the create endpoint's body, and the wizard's list
 * inside the site-setup transaction (owner decision 4). A template row takes
 * the template's name as its label, so the two never disagree; a row without
 * a template must bring its own label (validated by the schema).
 */
export async function insertMaintenancePlanRows(
  sql: SqlExecutor,
  context: RequestContext,
  input: {
    siteId: string;
    rows: readonly MaintenancePlanRowInput[];
    anchorDefault: string;
    clientChangeId?: string | null;
  },
): Promise<PlanRowRecord[]> {
  if (context.actor.kind !== 'employee') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
  }
  const created: PlanRowRecord[] = [];

  for (const row of input.rows) {
    let label = row.equipment_label ?? null;
    if ((row.template_id ?? null) !== null) {
      const templates = await sql.query<{ name: string; is_active: boolean }>(
        `select name, is_active from public.maintenance_checklist_templates
          where id = $1 and deleted_at is null`,
        [row.template_id],
      );
      const template = templates[0];
      if (template === undefined) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'רשימת הבדיקה לא נמצאה.', {
          field: 'template_id',
        });
      }
      if (!template.is_active) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'רשימת הבדיקה אינה פעילה.', {
          field: 'template_id',
        });
      }
      label = template.name;
    }
    if (label === null) {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'שורה ללא תבנית חייבת לציין סוג ציוד.',
        {
          field: 'equipment_label',
        },
      );
    }

    const inserted = await sql.query<PlanRowRecord>(
      `insert into public.site_maintenance_plan_rows as r
         (site_id, template_id, equipment_label, quantity, frequency_months,
          anchor_date, created_by_employee_id, client_change_id)
       values ($1, $2, $3, $4, $5, $6::date, $7, $8)
       on conflict (client_change_id) where client_change_id is not null do nothing
       returning ${ROW_COLUMNS}`,
      [
        input.siteId,
        row.template_id ?? null,
        label,
        row.quantity,
        row.frequency_months,
        row.anchor_date ?? input.anchorDefault,
        context.actor.employeeId,
        input.clientChangeId ?? null,
      ],
    );
    let record = inserted[0];
    if (record === undefined) {
      // The database backstop: this client_change_id already made its row —
      // a replay whose first answer was lost. The existing row is the answer.
      const existing = await sql.query<PlanRowRecord>(
        `select ${ROW_COLUMNS} from public.site_maintenance_plan_rows r
          where r.client_change_id = $1`,
        [input.clientChangeId],
      );
      record = existing[0]!;
      created.push(record);
      continue;
    }
    created.push(record);

    await writeAuditEntry(sql, context, {
      action: AUDIT_ACTIONS.MAINTENANCE_PLAN_ROW_ADDED,
      entityType: 'site_maintenance_plan_rows',
      entityId: record.id,
      siteId: asBranded<SiteId>(input.siteId),
      newValue: {
        equipment_label: record.equipment_label,
        template_id: record.template_id,
        quantity: record.quantity,
        frequency_months: record.frequency_months,
        anchor_date: record.anchor_date,
      },
    });
  }

  return created;
}

/**
 * Every equipment label ever used on any site's plan — the "types used
 * before" half of the closed list (owner decision 3): a free "other" label
 * becomes reusable by existing, with no types table. Read by the wizard,
 * where the site does not exist yet. Same audience as the plan screen.
 */
export const listMaintenanceLabelsRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/maintenance-plan/labels',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_maintenance_plans',
      action: 'read',
    });

    const rows = await database.query<{ label: string }>(
      `select distinct equipment_label as label
         from public.site_maintenance_plan_rows r
        where r.template_id is null${demoFilter(context, 'r')}
        order by equipment_label`,
    );

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map((row) => row.label) },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const listSiteMaintenancePlanRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/sites/:id/maintenance-plan',
  handle: async ({ context, database, params, meta }) => {
    const site = await loadSite(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_maintenance_plans',
      action: 'read',
      siteId: asBranded<SiteId>(site.id),
    });

    const rows = await database.query<PlanRowRecord>(
      `select ${ROW_COLUMNS}
         from public.site_maintenance_plan_rows r
        where r.site_id = $1${demoFilter(context, 'r')}
        order by r.active desc, r.equipment_label, r.created_at`,
      [site.id],
    );
    const last = await lastCompletions(
      database,
      rows.map((row) => row.id),
    );
    const today = businessDate(context.now);

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map((row) => serialiseRow(row, last.get(row.id), today)) },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const createMaintenancePlanRowRoute: RouteDefinition<CreateMaintenancePlanRowInput, never> =
  {
    method: 'POST',
    pattern: '/sites/:id/maintenance-plan/rows',
    bodySchema: createMaintenancePlanRowSchema,
    idempotent: true,
    handle: async ({ context, database, body, params, meta }) => {
      const site = await loadSite(database, params['id']!);
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'site_maintenance_plans',
        action: 'create',
        siteId: asBranded<SiteId>(site.id),
      });

      const anchorDefault = await defaultAnchor(database, context, site.id);
      const created = await database.transaction((tx) =>
        insertMaintenancePlanRows(tx, context, {
          siteId: site.id,
          rows: [body],
          anchorDefault,
          clientChangeId: body.client_change_id ?? null,
        }),
      );
      const record = created[0]!;

      return {
        status: 201,
        body: success(serialiseRow(record, undefined, businessDate(context.now)), meta),
      };
    },
  };

export const updateMaintenancePlanRowRoute: RouteDefinition<UpdateMaintenancePlanRowInput, never> =
  {
    method: 'PATCH',
    pattern: '/sites/:id/maintenance-plan/rows/:rowId',
    bodySchema: updateMaintenancePlanRowSchema,
    handle: async ({ context, database, body, params, meta }) => {
      const site = await loadSite(database, params['id']!);
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'site_maintenance_plans',
        action: 'update',
        siteId: asBranded<SiteId>(site.id),
      });
      if (context.actor.kind !== 'employee') {
        throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
      }
      const employeeId = context.actor.employeeId;

      const before = await loadPlanRow(database, params['rowId']!);
      if (before.site_id !== site.id) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'שורת התחזוקה המונעת לא נמצאה.');
      }
      if (body.expected_version != null && before.version !== body.expected_version) {
        throw new ApiError(
          API_ERROR_CODES.VERSION_CONFLICT,
          'השורה עודכנה במקום אחר. רעננו ונסו שוב.',
          {
            cause: `expected ${String(body.expected_version)}, server has ${String(before.version)}`,
          },
        );
      }

      const record = await database.transaction(async (tx) => {
        const updated = await tx.query<PlanRowRecord>(
          `update public.site_maintenance_plan_rows as r
              set equipment_label = case when r.template_id is null
                                         then coalesce($2, r.equipment_label)
                                         else r.equipment_label end,
                  quantity = coalesce($3, r.quantity),
                  frequency_months = coalesce($4, r.frequency_months),
                  anchor_date = coalesce($5::date, r.anchor_date),
                  active = coalesce($6, r.active),
                  disabled_at = case
                    when $6::boolean is false then coalesce(r.disabled_at, $7::timestamptz)
                    when $6::boolean is true then null
                    else r.disabled_at end,
                  disabled_by_employee_id = case
                    when $6::boolean is false then coalesce(r.disabled_by_employee_id, $8)
                    when $6::boolean is true then null
                    else r.disabled_by_employee_id end
            where r.id = $1 and r.version = $9
            returning ${ROW_COLUMNS}`,
          [
            before.id,
            body.equipment_label ?? null,
            body.quantity ?? null,
            body.frequency_months ?? null,
            body.anchor_date ?? null,
            body.active ?? null,
            context.now.toISOString(),
            employeeId,
            before.version,
          ],
        );
        const row = updated[0];
        if (row === undefined) {
          throw new ApiError(
            API_ERROR_CODES.VERSION_CONFLICT,
            'השורה עודכנה במקום אחר. רעננו ונסו שוב.',
            { cause: `version moved while updating plan row ${before.id}` },
          );
        }

        const action =
          body.active === false && before.active
            ? AUDIT_ACTIONS.MAINTENANCE_PLAN_ROW_DISABLED
            : body.active === true && !before.active
              ? AUDIT_ACTIONS.MAINTENANCE_PLAN_ROW_ENABLED
              : AUDIT_ACTIONS.MAINTENANCE_PLAN_ROW_UPDATED;
        await writeAuditEntry(tx, context, {
          action,
          entityType: 'site_maintenance_plan_rows',
          entityId: row.id,
          siteId: asBranded<SiteId>(site.id),
          previousValue: {
            equipment_label: before.equipment_label,
            quantity: before.quantity,
            frequency_months: before.frequency_months,
            anchor_date: before.anchor_date,
            active: before.active,
          },
          newValue: {
            equipment_label: row.equipment_label,
            quantity: row.quantity,
            frequency_months: row.frequency_months,
            anchor_date: row.anchor_date,
            active: row.active,
          },
        });
        return row;
      });

      const last = await lastCompletions(database, [record.id]);
      return {
        status: 200,
        body: success(serialiseRow(record, last.get(record.id), businessDate(context.now)), meta),
      };
    },
  };

export interface VisitMaintenanceDueEntry extends MaintenanceDue {
  plan_row_id: string;
  equipment_label: string;
  quantity: number;
  frequency_months: number;
  template_id: string | null;
}

export interface VisitMaintenanceDoneEntry {
  plan_row_id: string;
  equipment_label: string;
  quantity: number;
  due_date: string;
  completed_at: string;
  completed_by_name: string | null;
  found_defect: boolean;
  checklist_instance_id: string | null;
}

export interface VisitMaintenance {
  due: VisitMaintenanceDueEntry[];
  done: VisitMaintenanceDoneEntry[];
}

/**
 * What each of a set of visits asks for, and what was already marked on it —
 * the technician's day read and the staff visit read both call this. One
 * query per concern, over the active-rows and completions indexes.
 */
export async function maintenanceForVisits(
  sql: SqlExecutor,
  context: RequestContext,
  visits: readonly { id: string; site_id: string; scheduled_date: string }[],
): Promise<Map<string, VisitMaintenance>> {
  const result = new Map<string, VisitMaintenance>();
  if (visits.length === 0) return result;

  const siteIds = [...new Set(visits.map((visit) => visit.site_id))];
  const rows = await sql.query<PlanRowRecord>(
    `select ${ROW_COLUMNS}
       from public.site_maintenance_plan_rows r
      where r.site_id = any($1::uuid[]) and r.active${demoFilter(context, 'r')}`,
    [siteIds],
  );
  const last = await lastCompletions(
    sql,
    rows.map((row) => row.id),
  );
  const bySite = new Map<string, PlanRowRecord[]>();
  for (const row of rows) {
    const bucket = bySite.get(row.site_id) ?? [];
    bucket.push(row);
    bySite.set(row.site_id, bucket);
  }

  const done = await sql.query<{
    visit_id: string;
    plan_row_id: string;
    equipment_label: string;
    quantity: number;
    due_date: string;
    completed_at: Date;
    completed_by_name: string | null;
    found_defect: boolean;
    checklist_instance_id: string | null;
  }>(
    `select c.visit_id, c.plan_row_id, r.equipment_label, r.quantity,
            c.due_date::text as due_date, c.completed_at, e.full_name as completed_by_name,
            c.found_defect, c.checklist_instance_id
       from public.visit_maintenance_completions c
       join public.site_maintenance_plan_rows r on r.id = c.plan_row_id
       left join public.employees e on e.id = c.completed_by_employee_id
      where c.visit_id = any($1::uuid[])
      order by r.equipment_label`,
    [visits.map((visit) => visit.id)],
  );
  const doneByVisit = new Map<string, typeof done>();
  for (const completion of done) {
    const bucket = doneByVisit.get(completion.visit_id) ?? [];
    bucket.push(completion);
    doneByVisit.set(completion.visit_id, bucket);
  }

  for (const visit of visits) {
    const due = (bySite.get(visit.site_id) ?? [])
      .map((row) => {
        const state = maintenanceDueOn(
          row,
          last.get(row.id)?.last_due ?? null,
          visit.scheduled_date,
        );
        if (state === null) return null;
        return {
          plan_row_id: row.id,
          equipment_label: row.equipment_label,
          quantity: row.quantity,
          frequency_months: row.frequency_months,
          template_id: row.template_id,
          ...state,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((left, right) => left.equipment_label.localeCompare(right.equipment_label, 'he'));

    result.set(visit.id, {
      due,
      done: (doneByVisit.get(visit.id) ?? []).map((completion) => ({
        plan_row_id: completion.plan_row_id,
        equipment_label: completion.equipment_label,
        quantity: completion.quantity,
        due_date: completion.due_date,
        completed_at: toIsoString(completion.completed_at),
        completed_by_name: completion.completed_by_name,
        found_defect: completion.found_defect,
        checklist_instance_id: completion.checklist_instance_id,
      })),
    });
  }
  return result;
}

export const maintenancePlanRoutes = [
  listMaintenanceLabelsRoute,
  listSiteMaintenancePlanRoute,
  createMaintenancePlanRowRoute,
  updateMaintenancePlanRowRoute,
];
